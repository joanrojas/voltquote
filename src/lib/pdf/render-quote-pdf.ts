import "./register-pdfkit-standard-fonts";
import { renderToBuffer, type DocumentProps } from "@react-pdf/renderer";
import { createElement, type ReactElement } from "react";
import { loadDistributorProfile, salespersonFor } from "../distributor-profile";
import { loadSandboxCatalog } from "../sandbox-data";
import type { TenantContext } from "../tenant";
import { getWorkspace, requireApprovedQuote } from "../quote-service";
import { QuotePdfDocument, type QuotePdfModel } from "./quote-document";
import { renderSimpleQuotePdf } from "./simple-pdf";
import { ApiError } from "../errors";
import { appendAudit, getStore, hydrateStore, persistStore, idempotencyKey } from "../store";
import { newId } from "../ids";
import { assertCurrentRevision } from "../quote-revisions";
import { quoteFileName, quoteLabel } from "../quote-revision-view";
import { buildWhatsAppSummary } from "../whatsapp-summary";

export async function renderApprovedQuotePdf(
  tenant: TenantContext,
  rfqId: string,
  idempotency: string,
  expectedRevision?: number,
): Promise<{ buffer: Buffer; filename: string; whatsapp_summary: string }> {
  await hydrateStore(tenant.distributor_id);
  const cacheKey = idempotencyKey(tenant.distributor_id, `POST /api/rfqs/${rfqId}/export/pdf`, idempotency);
  const cached = getStore(tenant.distributor_id).idempotency.get(cacheKey);
  if (cached && cached.body && typeof cached.body === "object" && "pdf_base64" in (cached.body as object)) {
    const body = cached.body as { pdf_base64: string; filename: string; whatsapp_summary: string };
    return {
      buffer: Buffer.from(body.pdf_base64, "base64"),
      filename: body.filename,
      whatsapp_summary: body.whatsapp_summary,
    };
  }

  assertCurrentRevision(await requireApprovedQuote(tenant, rfqId), expectedRevision);
  const workspace = await getWorkspace(tenant, rfqId);
  const stored = getStore(tenant.distributor_id).rfqs.get(rfqId);
  if (!stored) {
    throw new ApiError(404, "NOT_FOUND", "Solicitud no encontrada");
  }
  const catalog = await loadSandboxCatalog();
  const profile = loadDistributorProfile(tenant.distributor_id);
  const model: QuotePdfModel = {
    distributor: catalog.distributor,
    profile,
    salesperson: salespersonFor(profile, tenant.user.email),
    customer: workspace.customer,
    projectName: stored.project_name?.trim() || null,
    quote: { ...stored.quote, folio: quoteLabel(stored.quote.folio, stored.revision) },
    totals: workspace.totals,
    lines: workspace.quote_lines.filter((line) => line.status_override !== "DISCARDED"),
    issuedAt: new Date().toLocaleDateString("es-MX", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "America/Mexico_City",
    }),
  };

  let buffer: Buffer;
  try {
    const rendered = await renderToBuffer(
      createElement(QuotePdfDocument, { model }) as ReactElement<DocumentProps>,
    );
    buffer = Buffer.from(rendered);
  } catch {
    buffer = renderSimpleQuotePdf(model);
  }
  if (!buffer || buffer.byteLength < 100 || buffer.subarray(0, 4).toString() !== "%PDF") {
    buffer = renderSimpleQuotePdf(model);
  }
  if (!buffer || buffer.byteLength < 100) {
    throw new ApiError(500, "PDF_RENDER_FAILED", "No se pudo generar el PDF");
  }

  const filename = quoteFileName(stored.quote.folio, stored.revision);
  stored.quote = { ...stored.quote, pdf_url: `memory://${filename}` };
  appendAudit({
    id: newId(),
    distributor_id: tenant.distributor_id,
    user_id: tenant.user.id,
    actor_id: tenant.actor_id,
    entity_type: "quote",
    entity_id: stored.quote.id,
    action: "EXPORT_PDF",
    payload: {
      folio: stored.quote.folio,
      revision: stored.revision ?? 1,
      bytes: buffer.byteLength,
      actor_id: tenant.actor_id,
      actor_name: tenant.user.full_name,
      viewer_mode: tenant.viewer_mode,
    },
    created_at: new Date().toISOString(),
  });
  await persistStore(tenant.distributor_id);

  const refreshed = await getWorkspace(tenant, rfqId);
  const whatsapp_summary =
    refreshed.whatsapp_summary ??
    buildWhatsAppSummary({
      folio: quoteLabel(stored.quote.folio, stored.revision),
      distributorName: catalog.distributor.legal_name,
      customerName: refreshed.customer?.legal_name ?? "Cliente",
      projectName: stored.project_name,
      quote: stored.quote,
      totals: refreshed.totals,
      lines: refreshed.quote_lines,
      pdfAttached: true,
    });
  getStore(tenant.distributor_id).idempotency.set(cacheKey, {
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
  await persistStore(tenant.distributor_id);

  return { buffer: Buffer.from(buffer), filename, whatsapp_summary };
}
