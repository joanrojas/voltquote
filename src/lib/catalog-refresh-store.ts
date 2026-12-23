import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { CatalogMappingSchema } from "./catalog-mapping";
import type { CatalogRefreshComparison } from "./catalog-fields";
import { ApiError } from "./errors";
import { postgresStoreEnabled, sandboxStoreDir, withAmbientClient } from "./store";

export type CatalogRefreshEventKind =
  | "REJECTED_SENDER"
  | "REJECTED_DISABLED"
  | "PENDING"
  | "APPLIED"
  | "EMAIL_ACCEPTED";

export interface CatalogRefreshSettings {
  email_loading_enabled: boolean;
  approved_senders: string[];
  catalog_inbound_email: string | null;
}

export interface CatalogRefreshPending {
  filename: string;
  content: Buffer;
  mapping: unknown;
  comparison: CatalogRefreshComparison;
  source: "UPLOAD" | "EMAIL";
  sender: string | null;
  created_at: string;
}

export interface CatalogRefreshEvent {
  kind: CatalogRefreshEventKind;
  sender: string | null;
  filename: string | null;
  detail: Record<string, unknown>;
  created_at: string;
}

const FILE_SUFFIX = ".catalog-refresh.json";

const SettingsSchema = z.object({
  email_loading_enabled: z.boolean(),
  approved_senders: z.array(z.string()),
  catalog_inbound_email: z.string().nullable(),
});

const FileSchema = z.object({
  settings: SettingsSchema,
  pending: z
    .object({
      filename: z.string(),
      content_b64: z.string(),
      mapping: z.unknown(),
      comparison: z.unknown(),
      source: z.enum(["UPLOAD", "EMAIL"]),
      sender: z.string().nullable(),
      created_at: z.string(),
    })
    .nullable(),
  events: z.array(
    z.object({
      kind: z.enum(["REJECTED_SENDER", "REJECTED_DISABLED", "PENDING", "APPLIED", "EMAIL_ACCEPTED"]),
      sender: z.string().nullable(),
      filename: z.string().nullable(),
      detail: z.record(z.unknown()),
      created_at: z.string(),
    }),
  ),
});

type RefreshFile = z.infer<typeof FileSchema>;

function unreadable(): ApiError {
  return new ApiError(
    503,
    "CATALOG_UNAVAILABLE",
    "No pudimos leer la carga del catálogo. Reintenta en unos segundos.",
  );
}

function refreshFilePath(distributorId: string): string {
  return join(sandboxStoreDir(), `${distributorId}${FILE_SUFFIX}`);
}

function emptyFile(): RefreshFile {
  return {
    settings: { email_loading_enabled: true, approved_senders: [], catalog_inbound_email: null },
    pending: null,
    events: [],
  };
}

function readRefreshFile(distributorId: string): RefreshFile {
  const path = refreshFilePath(distributorId);
  if (!existsSync(path)) return emptyFile();
  try {
    return FileSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    throw unreadable();
  }
}

function writeRefreshFile(distributorId: string, file: RefreshFile): void {
  mkdirSync(sandboxStoreDir(), { recursive: true });
  const path = refreshFilePath(distributorId);
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(file));
  renameSync(tmp, path);
}

export function catalogEmailLoadingGloballyEnabled(): boolean {
  const raw = process.env.CATALOG_EMAIL_LOADING?.trim().toLowerCase();
  if (!raw) return true;
  return !["0", "false", "off", "no"].includes(raw);
}

/** Keep pending/event filenames inside the Postgres CHECK of 1..120 characters. */
export function sanitizeCatalogFilename(name: string | null | undefined): string {
  const base = (name ?? "").replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = base.replace(/[^\w.\- ()[\]]+/g, "_");
  if (!cleaned) return "catalogo.csv";
  if (cleaned.length <= 120) return cleaned;
  const ext = cleaned.match(/\.[A-Za-z0-9]+$/)?.[0] ?? "";
  const stem = cleaned.slice(0, Math.max(1, 120 - ext.length));
  return `${stem}${ext}`.slice(0, 120) || "catalogo.csv";
}

export async function readCatalogRefreshSettings(distributorId: string): Promise<CatalogRefreshSettings> {
  if (!postgresStoreEnabled()) return readRefreshFile(distributorId).settings;
  try {
    return await withAmbientClient(distributorId, async (client) => {
      const result = await client.query<{
        email_loading_enabled: boolean | null;
        approved_senders: unknown;
        catalog_inbound_email: string | null;
      }>(
        `SELECT email_loading_enabled, approved_senders, catalog_inbound_email
           FROM catalog_import_state WHERE distributor_id = $1`,
        [distributorId],
      );
      const row = result.rows[0];
      return {
        email_loading_enabled: row?.email_loading_enabled ?? true,
        approved_senders: Array.isArray(row?.approved_senders)
          ? row!.approved_senders.filter((entry): entry is string => typeof entry === "string")
          : [],
        catalog_inbound_email: row?.catalog_inbound_email ?? null,
      };
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw unreadable();
  }
}

export async function writeCatalogRefreshSettings(
  distributorId: string,
  settings: CatalogRefreshSettings,
): Promise<void> {
  const approved = [...new Set(settings.approved_senders.map((entry) => entry.trim().toLowerCase()).filter(Boolean))];
  const next = { ...settings, approved_senders: approved };
  if (!postgresStoreEnabled()) {
    const file = readRefreshFile(distributorId);
    file.settings = next;
    writeRefreshFile(distributorId, file);
    return;
  }
  await withAmbientClient(distributorId, async (client) => {
    await client.query(
      "INSERT INTO catalog_import_state (distributor_id) VALUES ($1) ON CONFLICT (distributor_id) DO NOTHING",
      [distributorId],
    );
    await client.query(
      `UPDATE catalog_import_state
          SET email_loading_enabled = $2,
              approved_senders = $3::jsonb,
              catalog_inbound_email = $4,
              updated_at = NOW()
        WHERE distributor_id = $1`,
      [distributorId, next.email_loading_enabled, JSON.stringify(next.approved_senders), next.catalog_inbound_email],
    );
  });
}

export async function readCatalogRefreshPending(distributorId: string): Promise<CatalogRefreshPending | null> {
  if (!postgresStoreEnabled()) {
    const pending = readRefreshFile(distributorId).pending;
    if (!pending) return null;
    return {
      filename: pending.filename,
      content: Buffer.from(pending.content_b64, "base64"),
      mapping: pending.mapping,
      comparison: pending.comparison as CatalogRefreshComparison,
      source: pending.source,
      sender: pending.sender,
      created_at: pending.created_at,
    };
  }
  return withAmbientClient(distributorId, async (client) => {
    const result = await client.query<{
      filename: string;
      content: Buffer;
      mapping: unknown;
      comparison: CatalogRefreshComparison;
      source: "UPLOAD" | "EMAIL";
      sender: string | null;
      created_at: Date;
    }>(
      `SELECT filename, content, mapping, comparison, source, sender, created_at
         FROM catalog_refresh_pending WHERE distributor_id = $1`,
      [distributorId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      filename: row.filename,
      content: Buffer.isBuffer(row.content) ? row.content : Buffer.from(row.content),
      mapping: row.mapping,
      comparison: row.comparison,
      source: row.source,
      sender: row.sender,
      created_at: new Date(row.created_at).toISOString(),
    };
  });
}

export async function writeCatalogRefreshPending(
  distributorId: string,
  pending: CatalogRefreshPending,
): Promise<void> {
  if (pending.mapping != null) CatalogMappingSchema.parse(pending.mapping);
  const filename = sanitizeCatalogFilename(pending.filename);
  if (!postgresStoreEnabled()) {
    const file = readRefreshFile(distributorId);
    file.pending = {
      filename,
      content_b64: pending.content.toString("base64"),
      mapping: pending.mapping,
      comparison: pending.comparison,
      source: pending.source,
      sender: pending.sender,
      created_at: pending.created_at,
    };
    writeRefreshFile(distributorId, file);
    return;
  }
  await withAmbientClient(distributorId, async (client) => {
    await client.query(
      `INSERT INTO catalog_refresh_pending
         (distributor_id, filename, content, mapping, comparison, source, sender, created_at)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8)
       ON CONFLICT (distributor_id) DO UPDATE SET
         filename = EXCLUDED.filename,
         content = EXCLUDED.content,
         mapping = EXCLUDED.mapping,
         comparison = EXCLUDED.comparison,
         source = EXCLUDED.source,
         sender = EXCLUDED.sender,
         created_at = EXCLUDED.created_at`,
      [
        distributorId,
        filename,
        pending.content,
        pending.mapping == null ? null : JSON.stringify(pending.mapping),
        JSON.stringify(pending.comparison),
        pending.source,
        pending.sender,
        pending.created_at,
      ],
    );
  });
}

export async function clearCatalogRefreshPending(distributorId: string): Promise<void> {
  if (!postgresStoreEnabled()) {
    const file = readRefreshFile(distributorId);
    file.pending = null;
    writeRefreshFile(distributorId, file);
    return;
  }
  await withAmbientClient(distributorId, async (client) => {
    await client.query("DELETE FROM catalog_refresh_pending WHERE distributor_id = $1", [distributorId]);
  });
}

export async function recordCatalogRefreshEvent(
  distributorId: string,
  event: Omit<CatalogRefreshEvent, "created_at"> & { created_at?: string },
): Promise<void> {
  const created_at = event.created_at ?? new Date().toISOString();
  const filename = event.filename == null ? null : sanitizeCatalogFilename(event.filename);
  if (!postgresStoreEnabled()) {
    const file = readRefreshFile(distributorId);
    file.events.push({
      kind: event.kind,
      sender: event.sender,
      filename,
      detail: event.detail,
      created_at,
    });
    if (file.events.length > 200) file.events.splice(0, file.events.length - 200);
    writeRefreshFile(distributorId, file);
    return;
  }
  await withAmbientClient(distributorId, async (client) => {
    await client.query(
      `INSERT INTO catalog_refresh_event (distributor_id, kind, sender, filename, detail, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
      [distributorId, event.kind, event.sender, filename, JSON.stringify(event.detail), created_at],
    );
  });
}

export async function listCatalogRefreshEvents(distributorId: string): Promise<CatalogRefreshEvent[]> {
  if (!postgresStoreEnabled()) return readRefreshFile(distributorId).events;
  return withAmbientClient(distributorId, async (client) => {
    const result = await client.query<CatalogRefreshEvent>(
      `SELECT kind, sender, filename, detail, created_at
         FROM catalog_refresh_event
        WHERE distributor_id = $1
        ORDER BY created_at DESC
        LIMIT 50`,
      [distributorId],
    );
    return result.rows.map((row) => ({
      ...row,
      created_at: new Date(row.created_at).toISOString(),
    }));
  });
}

export function removeCatalogRefreshFiles(): void {
  const dir = sandboxStoreDir();
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (name.endsWith(FILE_SUFFIX)) rmSync(join(dir, name), { force: true });
  }
}

