import { SANDBOX_DISTRIBUTOR_ID, SANDBOX_SLUG } from "@voltquote/schema";
import { ApiError } from "./errors";
import { TENANT_B_ID } from "./types";
import {
  catalogEmailLoadingGloballyEnabled,
  readCatalogRefreshSettings,
  recordCatalogRefreshEvent,
  writeCatalogRefreshPending,
  writeCatalogRefreshSettings,
} from "./catalog-refresh-store";
import { commitCatalogUpload, previewCatalogUpload } from "./catalog-import";
import { inboundTenantContext } from "./inbound/idempotency";
import type { ParsedAttachment } from "./inbound/email-parser";
import {
  loadDemoChannelRoutes,
  resolveInboundEmailDistributor,
} from "./inbound/channel-routes";
import { loadSandboxCatalog } from "./sandbox-data";
import { listDirectoryPeople } from "./user-directory";

const CATALOG_LOCAL = /^catalogo(?:[.+].*)?$/i;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function defaultCatalogInboundEmail(distributorId: string): string {
  if (distributorId === SANDBOX_DISTRIBUTOR_ID) return `catalogo@${SANDBOX_SLUG}.voltquote.mx`;
  if (distributorId === TENANT_B_ID) return "catalogo@otro-tenant-demo.voltquote.mx";
  return `catalogo+${distributorId}@voltquote.mx`;
}

export function isCatalogInboundRecipient(recipients: string[]): boolean {
  return recipients.some((recipient) => {
    const local = recipient.trim().toLowerCase().split("@")[0] ?? "";
    return CATALOG_LOCAL.test(local);
  });
}

function catalogRecipientToInboundAlias(recipient: string): string | null {
  const normalized = recipient.trim().toLowerCase();
  const at = normalized.lastIndexOf("@");
  if (at < 1) return null;
  const local = normalized.slice(0, at);
  const domain = normalized.slice(at + 1);
  if (local === "catalogo") return `cotizaciones@${domain}`;
  if (local.startsWith("catalogo+")) return `cotizaciones+${local.slice("catalogo+".length)}@${domain}`;
  if (local.startsWith("catalogo.")) return `cotizaciones.${local.slice("catalogo.".length)}@${domain}`;
  return null;
}

function exactEmailChannelRoutes() {
  return loadDemoChannelRoutes().filter((route) => {
    if (route.channel !== "email") return false;
    const address = route.address_or_phone_id.trim().toLowerCase();
    return Boolean(address) && !address.startsWith("*@");
  });
}

function exactRouteDistributor(alias: string): string | null {
  try {
    return resolveInboundEmailDistributor(alias, exactEmailChannelRoutes()).distributor_id;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.code === "TENANT_UNMAPPED")) return null;
    throw error;
  }
}

async function demoSlugDistributor(alias: string): Promise<string | null> {
  const catalog = await loadSandboxCatalog();
  const slugToId = new Map<string, string>([
    [catalog.distributor.slug, catalog.distributor.id],
    [SANDBOX_SLUG, SANDBOX_DISTRIBUTOR_ID],
    [catalog.tenantB.slug, catalog.tenantB.id],
    ["otro-tenant-demo", TENANT_B_ID],
  ]);
  const email = alias.trim().toLowerCase();
  const plus = email.match(/^cotizaciones\+([a-z0-9-]+)@/i);
  const subdomain = email.match(/^cotizaciones@([a-z0-9-]+)\.voltquote\.mx$/i);
  const slug = plus?.[1] ?? subdomain?.[1] ?? null;
  return slug && slugToId.has(slug) ? slugToId.get(slug)! : null;
}

/** Built-in demo distributors plus every hosted distributor_id from VOLTQUOTE_USER_DIRECTORY. */
function catalogDistributorIds(): string[] {
  const ids = new Set<string>([SANDBOX_DISTRIBUTOR_ID, TENANT_B_ID]);
  for (const person of listDirectoryPeople()) {
    const distributorId = person.distributor_id.trim();
    if (distributorId) ids.add(distributorId);
  }
  return [...ids];
}

export async function resolveCatalogInboundDistributor(recipients: string[]): Promise<string> {
  const mapped = new Set<string>();
  const known = catalogDistributorIds();
  for (const recipient of recipients) {
    const normalized = recipient.trim().toLowerCase();
    const local = normalized.split("@")[0] ?? "";
    if (!CATALOG_LOCAL.test(local)) continue;

    const exact = exactRouteDistributor(normalized);
    if (exact) {
      mapped.add(exact);
      continue;
    }

    const inboundAlias = catalogRecipientToInboundAlias(normalized);
    if (inboundAlias) {
      const routed = exactRouteDistributor(inboundAlias);
      if (routed) {
        mapped.add(routed);
        continue;
      }
      const slugTenant = await demoSlugDistributor(inboundAlias);
      if (slugTenant) {
        mapped.add(slugTenant);
        continue;
      }
    }

    const plusUuid = local.startsWith("catalogo+") ? local.slice("catalogo+".length) : "";
    const plusDistributor = UUID_RE.test(plusUuid)
      ? known.find((id) => id.toLowerCase() === plusUuid.toLowerCase())
      : undefined;
    if (plusDistributor) {
      mapped.add(plusDistributor);
      continue;
    }

    for (const distributorId of known) {
      const settings = await readCatalogRefreshSettings(distributorId);
      const configured = settings.catalog_inbound_email?.trim().toLowerCase();
      if (configured && configured === normalized) mapped.add(distributorId);
      if (normalized === defaultCatalogInboundEmail(distributorId)) mapped.add(distributorId);
    }
  }
  if (mapped.size > 1) {
    throw new ApiError(403, "TENANT_UNMAPPED", "El correo de catálogo apunta a más de una distribuidora");
  }
  if (mapped.size === 1) return [...mapped][0]!;
  throw new ApiError(404, "TENANT_UNMAPPED", "El destinatario de catálogo no está mapeado a una distribuidora");
}

function catalogLog(event: string, fields: Record<string, string | number | boolean | null>): void {
  console.info(JSON.stringify({ event, ...fields }));
}

function catalogAttachment(attachments: ParsedAttachment[]): ParsedAttachment | null {
  return (
    attachments.find((file) => /\.(xlsx|csv|txt)$/i.test(file.name)) ??
    attachments.find((file) => /csv|spreadsheet|excel/i.test(file.mime)) ??
    null
  );
}

export async function handleCatalogInboundEmail(args: {
  distributorId: string;
  sender: string;
  attachments: ParsedAttachment[];
  messageId: string;
}): Promise<{ ok: true; catalog: true; pending: boolean; applied: boolean }> {
  const sender = args.sender.trim().toLowerCase();
  if (!catalogEmailLoadingGloballyEnabled()) {
    await recordCatalogRefreshEvent(args.distributorId, {
      kind: "REJECTED_DISABLED",
      sender,
      filename: null,
      detail: { reason: "email_loading_off" },
    });
    throw new ApiError(403, "CATALOG_EMAIL_DISABLED", "La carga de catálogo por correo está apagada.");
  }

  let settings = await readCatalogRefreshSettings(args.distributorId);
  if (!settings.catalog_inbound_email) {
    settings = { ...settings, catalog_inbound_email: defaultCatalogInboundEmail(args.distributorId) };
    await writeCatalogRefreshSettings(args.distributorId, settings);
  }
  if (!settings.email_loading_enabled) {
    await recordCatalogRefreshEvent(args.distributorId, {
      kind: "REJECTED_DISABLED",
      sender,
      filename: null,
      detail: { reason: "tenant_email_loading_off" },
    });
    throw new ApiError(403, "CATALOG_EMAIL_DISABLED", "La carga de catálogo por correo está apagada.");
  }

  const approved = settings.approved_senders.map((entry) => entry.toLowerCase());
  if (!approved.includes(sender)) {
    await recordCatalogRefreshEvent(args.distributorId, {
      kind: "REJECTED_SENDER",
      sender,
      filename: catalogAttachment(args.attachments)?.name ?? null,
      detail: { message_id: args.messageId },
    });
    catalogLog("catalog_email_rejected", {
      distributor_id: args.distributorId,
      reason: "unapproved_sender",
    });
    throw new ApiError(403, "SENDER_FORBIDDEN", "El remitente no está autorizado para cargar el catálogo.");
  }

  const file = catalogAttachment(args.attachments);
  if (!file) {
    throw new ApiError(400, "VALIDATION_ERROR", "Adjunta un archivo de catálogo .xlsx, .csv o .txt.");
  }

  const tenant = await inboundTenantContext(args.distributorId);
  const preview = await previewCatalogUpload(tenant, { name: file.name, bytes: file.buffer });
  if (preview.needs_mapping) {
    await recordCatalogRefreshEvent(args.distributorId, {
      kind: "PENDING",
      sender,
      filename: file.name,
      detail: { reason: "mapping_required" },
    });
    throw new ApiError(
      422,
      "CATALOG_MAPPING_REQUIRED",
      "Este archivo necesita que elijas las columnas una vez en Cargar catálogo.",
    );
  }

  if (preview.refresh.needs_confirmation) {
    await writeCatalogRefreshPending(args.distributorId, {
      filename: file.name,
      content: file.buffer,
      mapping: preview.mapping,
      comparison: preview.refresh,
      source: "EMAIL",
      sender,
      created_at: new Date().toISOString(),
    });
    await recordCatalogRefreshEvent(args.distributorId, {
      kind: "PENDING",
      sender,
      filename: file.name,
      detail: { reasons: preview.refresh.confirmation_reasons },
    });
    catalogLog("catalog_email_pending", { distributor_id: args.distributorId, pending: true });
    return { ok: true, catalog: true, pending: true, applied: false };
  }

  await commitCatalogUpload(tenant, { name: file.name, bytes: file.buffer }, `EMAIL:${args.messageId}`);
  await recordCatalogRefreshEvent(args.distributorId, {
    kind: "EMAIL_ACCEPTED",
    sender,
    filename: file.name,
    detail: { applied: true },
  });
  catalogLog("catalog_email_applied", { distributor_id: args.distributorId, applied: true });
  return { ok: true, catalog: true, pending: false, applied: true };
}
