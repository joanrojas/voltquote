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

const CATALOG_LOCAL = /^catalogo(?:[.+].*)?$/i;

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

export async function resolveCatalogInboundDistributor(recipients: string[]): Promise<string> {
  const mapped = new Set<string>();
  for (const recipient of recipients) {
    const normalized = recipient.trim().toLowerCase();
    const [local, domain] = normalized.split("@");
    if (!local || !domain || !CATALOG_LOCAL.test(local)) continue;
    if (normalized === defaultCatalogInboundEmail(SANDBOX_DISTRIBUTOR_ID)) mapped.add(SANDBOX_DISTRIBUTOR_ID);
    if (normalized === defaultCatalogInboundEmail(TENANT_B_ID)) mapped.add(TENANT_B_ID);
    if (local === `catalogo+${SANDBOX_SLUG}` || domain === `${SANDBOX_SLUG}.voltquote.mx`) {
      mapped.add(SANDBOX_DISTRIBUTOR_ID);
    }
    if (local === "catalogo+otro-tenant-demo" || domain === "otro-tenant-demo.voltquote.mx") {
      mapped.add(TENANT_B_ID);
    }
    if (local === "catalogo" && (domain.endsWith(".resend.app") || domain === "inbound.voltquote.mx")) {
      mapped.add(SANDBOX_DISTRIBUTOR_ID);
    }
    const settingsA = await readCatalogRefreshSettings(SANDBOX_DISTRIBUTOR_ID);
    const settingsB = await readCatalogRefreshSettings(TENANT_B_ID);
    if (settingsA.catalog_inbound_email && normalized === settingsA.catalog_inbound_email.toLowerCase()) {
      mapped.add(SANDBOX_DISTRIBUTOR_ID);
    }
    if (settingsB.catalog_inbound_email && normalized === settingsB.catalog_inbound_email.toLowerCase()) {
      mapped.add(TENANT_B_ID);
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
