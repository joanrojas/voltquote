import {
  exportQuoteErp,
  type ExportFormat,
  type ExportQuoteInput,
  type ExportQuoteLine,
} from "@voltquote/erp-connectors";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { resolveCustomerRecord } from "./customer-service";
import { ApiError } from "./errors";
import { newId } from "./ids";
import { assertCurrentRevision } from "./quote-revisions";
import { quoteLabel } from "./quote-revision-view";
import { loadSandboxCatalog } from "./sandbox-data";
import { appendAudit, getStore, hydrateStore, idempotencyKey, persistStore } from "./store";
import type { TenantContext } from "./tenant";
import type { StoredRfq, WorkspaceQuoteLine } from "./types";

export const ERP_ORDER_FORMATS = ["MICROSIP", "CONTPAQI", "ASPEL_SAE"] as const;
export type ErpOrderFormat = (typeof ERP_ORDER_FORMATS)[number];

const FORMAT_MAP: Record<
  ErpOrderFormat,
  { exportFormat: ExportFormat; slug: string; extension: string; label: string }
> = {
  MICROSIP: { exportFormat: "MICROSIP_TXT", slug: "microsip", extension: "txt", label: "Microsip" },
  CONTPAQI: { exportFormat: "CONTPAQI_TXT", slug: "contpaqi", extension: "txt", label: "CONTPAQi Comercial" },
  ASPEL_SAE: { exportFormat: "ASPEL_SAE_CSV", slug: "aspel", extension: "csv", label: "Aspel SAE" },
};

export interface ErpOrderArtifact {
  format: ErpOrderFormat;
  filename: string;
  content_type: string;
  bytes: Buffer;
  sha256: string;
  confirmation: string;
}

export function parseErpOrderFormat(value: unknown): ErpOrderFormat {
  const raw = String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
  if (raw === "MICROSIP" || raw === "MICROSIP_TXT") return "MICROSIP";
  if (raw === "CONTPAQI" || raw === "CONTPAQI_COMERCIAL" || raw === "CONTPAQI_TXT") return "CONTPAQI";
  if (raw === "ASPEL" || raw === "ASPEL_SAE" || raw === "ASPEL_SAE_CSV") return "ASPEL_SAE";
  throw new ApiError(400, "VALIDATION_ERROR", "Selecciona Microsip, CONTPAQi Comercial o Aspel SAE");
}

export function pedidoFilename(folio: string, format: ErpOrderFormat): string {
  const spec = FORMAT_MAP[format];
  return `pedido-${folio}-${spec.slug}.${spec.extension}`;
}

export function isPricedExportLine(line: WorkspaceQuoteLine): boolean {
  if (line.status_override !== "ACTIVE") return false;
  if (!line.matched_sku_id || !line.sku?.erp_code) return false;
  if (!(line.unit_net_price > 0) || !(line.line_total > 0)) return false;
  return true;
}

export async function markQuoteWon(
  tenant: TenantContext,
  rfqId: string,
  idempotency: string,
  expectedRevision?: number,
) {
  await hydrateStore(tenant.distributor_id);
  const route = `POST /api/rfqs/${rfqId}/won`;
  const cached = readIdempotent(tenant.distributor_id, route, idempotency);
  if (cached) return cached;

  const stored = requireTenantQuote(tenant, rfqId);
  assertCurrentRevision(stored, expectedRevision);
  if (stored.quote.status === "WON") {
    const payload = wonPayload(stored);
    writeIdempotent(tenant.distributor_id, route, idempotency, 200, payload);
    return payload;
  }
  if (stored.quote.status !== "APPROVED" && stored.quote.status !== "SENT") {
    throw new ApiError(422, "QUOTE_NOT_APPROVED", "Solo una cotización aprobada o enviada puede marcarse como Ganada");
  }

  const previousStatus = stored.quote.status;
  stored.quote = { ...stored.quote, status: "WON", version: stored.quote.version + 1 };
  stored.rfq = { ...stored.rfq, status: "WON" };
  appendAudit({
    id: newId(),
    distributor_id: tenant.distributor_id,
    user_id: tenant.user.id,
    actor_id: tenant.actor_id,
    entity_type: "quote",
    entity_id: stored.quote.id,
    action: "MARK_WON",
    payload: {
      folio: stored.quote.folio,
      revision: stored.revision ?? 1,
      previous_status: previousStatus,
      status: "WON",
      actor_id: tenant.actor_id,
      actor_name: tenant.user.full_name,
      viewer_email: tenant.user.email,
      viewer_mode: tenant.viewer_mode,
    },
    created_at: new Date().toISOString(),
  });

  const payload = wonPayload(stored);
  writeIdempotent(tenant.distributor_id, route, idempotency, 200, payload);
  await persistStore(tenant.distributor_id);
  return payload;
}

export async function exportWonOrder(
  tenant: TenantContext,
  rfqId: string,
  format: ErpOrderFormat,
  idempotency: string,
): Promise<ErpOrderArtifact> {
  await hydrateStore(tenant.distributor_id);
  const stored = requireTenantQuote(tenant, rfqId);
  if (stored.quote.status !== "WON") {
    throw new ApiError(422, "QUOTE_NOT_WON", "Confirma el pedido del comprador antes de exportarlo al ERP.");
  }
  if (!stored.quote.approved_by_user_id?.trim()) {
    throw new ApiError(422, "APPROVAL_GATE_BLOCKED", "Falta la identidad de quien aprobó la cotización. Solicita una revisión.");
  }

  // Only the demo distributor can resolve buyers from the sandbox catalog.
  const catalog = tenant.distributor_id === SANDBOX_DISTRIBUTOR_ID
    ? await loadSandboxCatalog()
    : { customers: [], customerByErpId: new Map() };
  const customer = await resolveCustomerRecord(tenant, catalog, stored.rfq.customer_id);
  if (!customer?.erp_customer_id.trim()) {
    throw new ApiError(422, "CUSTOMER_NOT_RESOLVED", "Verifica el comprador de la cotización antes de exportar el pedido.");
  }
  const priced = stored.quote_lines.filter(isPricedExportLine);
  if (priced.length === 0) {
    throw new ApiError(422, "NO_PRICED_LINES", "Revisa las partidas. El pedido requiere al menos una partida activa con SKU y precio.");
  }

  const route = `POST /api/rfqs/${rfqId}/export/erp`;
  const cacheKey = idempotencyKey(tenant.distributor_id, `${route}:${format}`, idempotency);
  const cached = getStore(tenant.distributor_id).idempotency.get(cacheKey);
  if (cached && cached.body && typeof cached.body === "object" && "bytes_base64" in (cached.body as object)) {
    const body = cached.body as {
      format: ErpOrderFormat;
      filename: string;
      content_type: string;
      bytes_base64: string;
      sha256: string;
      confirmation: string;
    };
    return {
      format: body.format,
      filename: body.filename,
      content_type: body.content_type,
      bytes: Buffer.from(body.bytes_base64, "base64"),
      sha256: body.sha256,
      confirmation: body.confirmation,
    };
  }

  const input = toExportQuote(stored, priced, customer);
  const spec = FORMAT_MAP[format];
  let artifact;
  try {
    artifact = await exportQuoteErp(input, spec.exportFormat);
  } catch (error) {
    const reasons = (error as { reasons?: string[] }).reasons;
    throw new ApiError(
      409,
      "EXPORT_BLOCKED",
      "Revisa las partidas y los totales de la cotización antes de volver a exportar.",
      reasons ? { reasons } : undefined,
    );
  }

  const filename = pedidoFilename(stored.quote.folio, format);
  const confirmation = `Pedido de Venta ${stored.quote.folio} exportado para ${spec.label}. Impórtalo en tu ERP. VoltQuote no escribe tablas del ERP ni timbra CFDI 4.0.`;
  stored.quote = { ...stored.quote, erp_export_url: `memory://${filename}` };
  appendAudit({
    id: newId(),
    distributor_id: tenant.distributor_id,
    user_id: tenant.user.id,
    actor_id: tenant.actor_id,
    entity_type: "quote",
    entity_id: stored.quote.id,
    action: "EXPORT_ERP",
    payload: {
      format: spec.exportFormat,
      quote_id: stored.quote.id,
      folio: stored.quote.folio,
      revision: stored.revision ?? 1,
      filename,
      file_sha256: artifact.sha256,
      excluded_unpriced_lines: stored.quote_lines.length - priced.length,
      actor_id: tenant.actor_id,
      actor_name: tenant.user.full_name,
      viewer_email: tenant.user.email,
      viewer_mode: tenant.viewer_mode,
      cfdi_timbrado: false,
      erp_writeback: false,
    },
    created_at: new Date().toISOString(),
  });

  const result: ErpOrderArtifact = {
    format,
    filename,
    content_type: artifact.content_type,
    bytes: artifact.bytes,
    sha256: artifact.sha256,
    confirmation,
  };
  getStore(tenant.distributor_id).idempotency.set(cacheKey, {
    key: idempotency,
    distributor_id: tenant.distributor_id,
    route: `${route}:${format}`,
    status: 200,
    body: {
      format,
      filename,
      content_type: result.content_type,
      bytes_base64: result.bytes.toString("base64"),
      sha256: result.sha256,
      confirmation,
    },
    created_at: Date.now(),
  });
  await persistStore(tenant.distributor_id);
  return result;
}

function toExportQuote(
  stored: StoredRfq,
  priced: WorkspaceQuoteLine[],
  customer: ExportQuoteInput["customer"],
): ExportQuoteInput {
  const lines: ExportQuoteLine[] = priced.map((line) => {
    return {
      line_number: line.line_number,
      matched_sku_id: line.matched_sku_id,
      erp_code: line.sku?.erp_code ?? "",
      description: line.sku?.raw_description ?? line.raw_text,
      traffic_light: exportTrafficLight(line),
      quoted_qty: line.quoted_qty,
      quoted_uom: line.quoted_uom,
      unit_list_price: line.unit_list_price,
      discount_pct: line.discount_pct,
      unit_net_price: line.unit_net_price,
      line_total: line.line_total,
    };
  });

  return {
    id: stored.quote.id,
    folio: stored.quote.folio,
    status: stored.quote.status,
    approved_by_user_id: stored.quote.approved_by_user_id,
    currency: stored.quote.currency,
    fx_rate_applied: stored.quote.fx_rate_applied,
    subtotal: stored.quote.subtotal,
    iva_amount: stored.quote.iva_amount,
    grand_total: stored.quote.grand_total,
    valid_until: stored.quote.valid_until,
    issued_at: stored.quote.approved_at ?? new Date().toISOString(),
    customer,
    lines,
  };
}

export function exportTrafficLight(line: WorkspaceQuoteLine): WorkspaceQuoteLine["traffic_light"] {
  const onlyApprovedMargin =
    line.traffic_light === "RED" &&
    line.flags.includes("BELOW_MARGIN_FLOOR") &&
    !line.flags.includes("ZERO_STOCK") &&
    !line.flags.includes("LINE_VALUE_OUTLIER") &&
    line.match_type !== "UNMATCHED" &&
    Boolean(line.margin_approved_by_user_id);
  return onlyApprovedMargin ? "YELLOW" : line.traffic_light;
}

function requireTenantQuote(tenant: TenantContext, rfqId: string): StoredRfq {
  const stored = getStore(tenant.distributor_id).rfqs.get(rfqId);
  if (!stored || stored.rfq.distributor_id !== tenant.distributor_id || stored.quote.distributor_id !== tenant.distributor_id) {
    throw new ApiError(404, "NOT_FOUND", "Solicitud no encontrada");
  }
  return stored;
}

function wonPayload(stored: StoredRfq) {
  return {
    rfq_id: stored.rfq.id,
    quote_id: stored.quote.id,
    folio: stored.quote.folio,
    status: stored.quote.status,
    rfq_status: stored.rfq.status,
    version: stored.quote.version,
    message: `Cotización ${quoteLabel(stored.quote.folio, stored.revision)} marcada como Ganada.`,
  };
}

function readIdempotent(distributorId: string, route: string, key: string): unknown | null {
  const rec = getStore(distributorId).idempotency.get(idempotencyKey(distributorId, route, key));
  if (!rec) return null;
  if (Date.now() - rec.created_at > 24 * 3_600_000) return null;
  return rec.body;
}

function writeIdempotent(distributorId: string, route: string, key: string, status: number, body: unknown) {
  getStore(distributorId).idempotency.set(idempotencyKey(distributorId, route, key), {
    key,
    distributor_id: distributorId,
    route,
    status,
    body,
    created_at: Date.now(),
  });
}
