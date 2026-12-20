import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { gunzipSync } from "node:zlib";
import type { IngestEntityType } from "@voltquote/schema";
import { previewTier1 } from "../tier1/preview.js";
import { loadBuiltinPreset, listBuiltinPresets } from "../tier1/presets.js";
import { exportQuoteErp, type ExportFormat, type ExportQuoteInput } from "../exporters/index.js";
import { IngestService } from "../ingest/service.js";
import type { ColumnMappingProfileConfig } from "@voltquote/schema";

export interface QuoteStore {
  get(distributorId: string, quoteId: string): ExportQuoteInput | undefined;
  save(distributorId: string, quote: ExportQuoteInput): void;
}

export class MemoryQuoteStore implements QuoteStore {
  private readonly rows = new Map<string, ExportQuoteInput>();
  get(distributorId: string, quoteId: string) {
    return this.rows.get(`${distributorId}::${quoteId}`);
  }
  save(distributorId: string, quote: ExportQuoteInput) {
    this.rows.set(`${distributorId}::${quote.id}`, quote);
  }
}

export function createConnectorServer(service: IngestService, quotes = new MemoryQuoteStore()): Server {
  return createServer(async (req, res) => {
    try {
      await handle(req, res, service, quotes);
    } catch (err) {
      const status = (err as { status?: number }).status ?? 500;
      json(res, status, { error: err instanceof Error ? err.message : String(err) });
    }
  });
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  service: IngestService,
  quotes: MemoryQuoteStore,
) {
  const url = new URL(req.url ?? "/", "http://localhost");
  const principal = service.authenticate(header(req, "authorization"));

  if (req.method === "POST" && url.pathname === "/v1/ingest/runs") {
    const body = await readJson(req);
    const run = service.openRun(principal, body as never);
    return json(res, 201, run);
  }

  if (req.method === "POST" && url.pathname === "/v1/ingest/snapshots") {
    const raw = await readBody(req);
    const encoding = header(req, "content-encoding");
    const text = encoding?.includes("gzip") ? gunzipSync(raw).toString("utf8") : raw.toString("utf8");
    if (Buffer.byteLength(text, "utf8") > 5 * 1024 * 1024) {
      return json(res, 413, { error: "Chunk exceeds 5 MB uncompressed" });
    }
    const records = parseJsonlOrArray(text);
    if (records.length > 5000) return json(res, 413, { error: "Chunk exceeds 5000 rows" });
    const receipt = service.stageChunk(principal, {
      sync_run_id: requiredHeader(req, "x-sync-run-id"),
      chunk_seq: Number(requiredHeader(req, "x-chunk-seq")),
      entity_type: requiredHeader(req, "x-entity-type") as IngestEntityType,
      idempotency_key: requiredHeader(req, "idempotency-key"),
      records,
    });
    return json(res, 200, receipt);
  }

  const commitMatch = url.pathname.match(/^\/v1\/ingest\/runs\/([^/]+)\/commit$/);
  if (req.method === "POST" && commitMatch) {
    return json(res, 200, service.commit(principal, commitMatch[1]!));
  }

  const runMatch = url.pathname.match(/^\/v1\/ingest\/runs\/([^/]+)$/);
  if (req.method === "GET" && runMatch) {
    return json(res, 200, service.getRun(principal, runMatch[1]!));
  }

  if (req.method === "GET" && url.pathname === "/v1/tier1/presets") {
    return json(res, 200, listBuiltinPresets());
  }

  if (req.method === "POST" && url.pathname === "/v1/tier1/profiles") {
    const body = (await readJson(req)) as { name: string; config: ColumnMappingProfileConfig };
    return json(res, 201, service.saveProfile(principal, body.name, body.config));
  }

  if (req.method === "GET" && url.pathname === "/v1/tier1/profiles") {
    return json(res, 200, service.listProfiles(principal));
  }

  if (req.method === "POST" && url.pathname === "/v1/tier1/preview") {
    const body = await readJson(req);
    const payload = body as {
      filename: string;
      content_base64: string;
      profile_id?: string;
      preset?: string;
      profile?: ColumnMappingProfileConfig;
    };
    const bytes = Buffer.from(payload.content_base64, "base64");
    const profile =
      payload.profile ??
      (payload.preset ? loadBuiltinPreset(payload.preset) : undefined) ??
      (payload.profile_id ? service.getProfile(principal, payload.profile_id)?.config : undefined);
    if (!profile) return json(res, 400, { error: "profile, profile_id, or preset required" });
    const preview = await previewTier1({
      bytes,
      filename: payload.filename,
      profile,
      live: service.liveCatalog(principal),
      copper_ttl_hours: 48,
      now: new Date(),
    });
    return json(res, 200, preview);
  }

  const exportMatch = url.pathname.match(/^\/v1\/quotes\/([^/]+)\/export-erp$/);
  if (req.method === "POST" && exportMatch) {
    const format = (url.searchParams.get("format") ?? "") as ExportFormat;
    const quote = quotes.get(principal.distributor_id, exportMatch[1]!);
    if (!quote) return json(res, 404, { error: "Quote not found" });
    const artifact = await exportQuoteErp(quote, format);
    service.recordExport(principal, quote.id, artifact);
    return json(res, 200, {
      format,
      filename: artifact.filename,
      content_type: artifact.content_type,
      sha256: artifact.sha256,
      content_base64: artifact.bytes.toString("base64"),
    });
  }

  json(res, 404, { error: "Not found" });
}

function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function requiredHeader(req: IncomingMessage, name: string): string {
  const value = header(req, name);
  if (!value) {
    const err = new Error(`Missing header ${name}`) as Error & { status: number };
    err.status = 400;
    throw err;
  }
  return value;
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const raw = await readBody(req);
  if (raw.length === 0) return {};
  return JSON.parse(raw.toString("utf8"));
}

function parseJsonlOrArray(text: string): unknown[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) return JSON.parse(trimmed) as unknown[];
  return trimmed
    .split(/\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function json(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(payload);
}
