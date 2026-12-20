import { renderToBuffer, type DocumentProps } from "@react-pdf/renderer";
import { createElement, type ReactElement } from "react";
import { loadSandboxCatalog } from "../sandbox-data";
import type { TenantContext } from "../tenant";
import { getWorkspace, requireApprovedQuote } from "../quote-service";
import { QuotePdfDocument, type QuotePdfModel } from "./quote-document";
import { ApiError } from "../errors";
import { appendAudit, getStore, idempotencyKey } from "../store";
import { newId } from "../ids";

export async function renderApprovedQuotePdf(
  tenant: TenantContext,
  rfqId: string,
  idempotency: string,
): Promise<{ buffer: Buffer; filename: string; whatsapp_summary: string }> {
  const cacheKey = idempotencyKey(tenant.distributor_id, `POST /api/rfqs/${rfqId}/export/pdf`, idempotency);
  const cached = getStore().idempotency.get(cacheKey);
  if (cached && cached.body && typeof cached.body === "object" && "pdf_base64" in (cached.body as object)) {
    const body = cached.body as { pdf_base64: string; filename: string; whatsapp_summary: string };
    return {
      buffer: Buffer.from(body.pdf_base64, "base64"),
      filename: body.filename,
      whatsapp_summary: body.whatsapp_summary,
    };
  }

  const stored = await requireApprovedQuote(tenant, rfqId);
  const workspace = await getWorkspace(tenant, rfqId);
  const catalog = await loadSandboxCatalog();
  const model: QuotePdfModel = {
    distributor: catalog.distributor,
    customer: workspace.customer,
    quote: stored.quote,
    totals: workspace.totals,
    lines: workspace.quote_lines,
    issuedAt: new Date().toLocaleString("es-MX", { timeZone: "America/Mexico_City" }),
  };

  const buffer = await renderToBuffer(
    createElement(QuotePdfDocument, { model }) as ReactElement<DocumentProps>,
  );
  if (!buffer || buffer.byteLength < 100) {
    throw new ApiError(500, "PDF_RENDER_FAILED", "No se pudo generar el PDF");
  }

  const filename = `${stored.quote.folio}.pdf`;
  stored.quote = { ...stored.quote, pdf_url: `memory://${filename}` };
  appendAudit({
    id: newId(),
    distributor_id: tenant.distributor_id,
    user_id: tenant.user.id,
    entity_type: "quote",
    entity_id: stored.quote.id,
    action: "EXPORT_PDF",
    payload: { folio: stored.quote.folio, bytes: buffer.byteLength },
    created_at: new Date().toISOString(),
  });

  const whatsapp_summary = workspace.whatsapp_summary ?? "";
  getStore().idempotency.set(cacheKey, {
    key: idempotency,
    distributor_id: tenant.distributor_id,
    route: `POST /api/rfqs/${rfqId}/export/pdf`,
    status: 200,
    body: {
      pdf_base64: Buffer.from(buffer).toString("base64"),
      filename,
      whatsapp_summary,
    },
    created_at: Date.now(),
  });

  return { buffer: Buffer.from(buffer), filename, whatsapp_summary };
}
