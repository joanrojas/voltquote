"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { ErpOrderPanel } from "@/components/erp-order-panel";
import { LostSaleCapture } from "@/components/LostSaleModal";
import { ActionButton, actionClass } from "@/components/ui/action-button";
import { AlertBanner } from "@/components/ui/feedback";
import { MoneyCell } from "@/components/ui/money-cell";
import { TableSkeleton } from "@/components/ui/skeleton";
import { api, newIdempotencyKey } from "@/lib/api-client";
import { requiresNomDisclaimer } from "@/lib/exception-review";
import { importeConLetra } from "@/lib/money";
import { deliveryLabel } from "@/lib/quote-output";
import type { RfqWorkspaceResponse } from "@/lib/types";
import { quoteFileName, quoteLabel } from "@/lib/quote-revision-view";
import { CreditHoldNotice } from "@/components/rfq/credit-hold-notice";
import { draftStepLabel, nextStep } from "@/components/rfq/next-step";
import { QuoteRevisionPanel } from "@/components/rfq/quote-revision-panel";
import { QUOTE_STATUS_LABEL } from "@/components/rfq/workbench-utils";

export default function QuotePreviewPage() {
  const params = useParams<{ id: string }>();
  const rfqId = params.id;
  const [copied, setCopied] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfOk, setPdfOk] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const workspace = useQuery({
    queryKey: ["rfq", rfqId],
    queryFn: () => api<RfqWorkspaceResponse>(`/api/rfqs/${rfqId}`),
  });

  const data = workspace.data;
  if (workspace.isLoading) {
    return (
      <main className="p-6">
        <TableSkeleton rows={6} columns={6} />
      </main>
    );
  }
  if (workspace.error || !data) {
    return (
      <main className="mx-auto max-w-xl space-y-3 p-6">
        <AlertBanner>
          {(workspace.error as Error | undefined)?.message ??
            "No se pudo cargar la vista previa. Revisa tu conexión e inténtalo de nuevo."}
        </AlertBanner>
        <ActionButton variant="secondary" onClick={() => void workspace.refetch()}>
          Reintentar
        </ActionButton>
      </main>
    );
  }

  const label = quoteLabel(data.quote.folio, data.revision);
  const approved =
    data.quote.status === "APPROVED" || data.quote.status === "SENT" || data.quote.status === "WON";

  async function downloadPdf() {
    setPdfError(null);
    setPdfBusy(true);
    try {
      const response = await fetch(`/api/rfqs/${rfqId}/export/pdf`, {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey() },
        body: JSON.stringify({ expected_revision: data?.revision }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
        setPdfError(payload?.error?.message ?? "No se pudo exportar el PDF");
        setPdfOk(false);
        return;
      }
      const blob = await response.blob();
      if (!blob.size) {
        setPdfError("El PDF llegó vacío");
        setPdfOk(false);
        return;
      }
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = data ? quoteFileName(data.quote.folio, data.revision) : "cotizacion.pdf";
      anchor.click();
      URL.revokeObjectURL(url);
      setPdfOk(true);
      await workspace.refetch();
    } catch (error) {
      setPdfError(error instanceof Error ? error.message : "No se pudo exportar el PDF");
      setPdfOk(false);
    } finally {
      setPdfBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-5xl space-y-4 px-4 py-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex gap-3 text-sm">
            <Link href="/" className="text-copper-700 underline">
              Bandeja
            </Link>
            <Link href={`/rfqs/${rfqId}`} className="text-copper-700 underline">
              Volver a la cotización
            </Link>
          </div>
          <h2 className="mt-2 text-2xl font-semibold text-ink-950">
            {label} · {QUOTE_STATUS_LABEL[data.quote.status] ?? data.quote.status}
          </h2>
          <p className="mt-2 text-sm text-slate-500">Borrador → Aprobada → Enviada → Ganada / Perdida</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {data.quote.status === "DRAFT" ? (
            <Link href={`/rfqs/${rfqId}`} data-variant="primary" className={actionClass("primary")}>
              {draftStepLabel(nextStep(data))}
            </Link>
          ) : null}
          <ActionButton
            variant="secondary"
            disabled={!approved || pdfBusy}
            busy={pdfBusy}
            busyLabel="Generando PDF…"
            onClick={() => void downloadPdf()}
          >
            Descargar PDF
          </ActionButton>
        </div>
      </div>

      {!data.rfq.customer_id ? (
        <AlertBanner>
          Cliente sin asignar: precios de lista. Vuelve a la cotización y asigna un cliente para aprobar, enviar o exportar.
        </AlertBanner>
      ) : null}
      {data.credit_hold ? <CreditHoldNotice hold={data.credit_hold} /> : null}
      {data.quote.status === "DRAFT" ? (
        <AlertBanner tone="info">
          Es un borrador. Podrás descargar el PDF y copiar el mensaje cuando apruebes la cotización.
        </AlertBanner>
      ) : null}
      {pdfError ? <AlertBanner>{pdfError}</AlertBanner> : null}
      {pdfOk ? <AlertBanner tone="notice">PDF descargado correctamente.</AlertBanner> : null}

      <ErpOrderPanel rfqId={rfqId} workspace={data} onChanged={() => workspace.refetch()} />

      <LostSaleCapture rfqId={rfqId} workspace={data} onChanged={() => workspace.refetch()} />

      <QuoteRevisionPanel data={data} />

      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-panel sm:p-6">
        <p className="text-xs uppercase tracking-wide text-slate-500">{data.distributor.legal_name}</p>
        <h3 className="text-xl font-semibold">Cotización {label}</h3>
        <p className="text-sm text-slate-600">
          {data.customer?.legal_name ?? "Cliente sin asignar"}
          {data.customer?.rfc ? ` · RFC ${data.customer.rfc}` : ""} · Vigencia {data.quote.valid_until}
        </p>
        <p className="mt-2 text-sm">
          Moneda: {data.quote.currency} · Tipo de cambio aplicado: ${data.totals.fx_rate_applied} MXN/USD
        </p>
        <div className="overflow-x-auto">
          <table className="mt-4 min-w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-2 py-2">#</th>
                <th className="px-2 py-2">Código</th>
                <th className="px-2 py-2">Descripción</th>
                <th className="px-2 py-2">Cant.</th>
                <th className="px-2 py-2">P. Neto</th>
                <th className="px-2 py-2">Importe</th>
              </tr>
            </thead>
            <tbody>
              {data.quote_lines
                .filter((line) => line.status_override !== "DISCARDED")
                .map((line) => {
                  const pending = line.status_override === "POR_COTIZAR";
                  const delivery = deliveryLabel(line);
                  return (
                    <tr key={line.id} className="border-t">
                      <td className="vq-tabular px-2 py-2">{line.line_number}</td>
                      <td className="px-2 py-2 font-mono text-xs">{line.sku?.erp_code ?? "—"}</td>
                      <td className="px-2 py-2">
                        {line.sku?.raw_description ?? line.raw_text}
                        {requiresNomDisclaimer(line)
                          ? line.match_type === "MANUAL"
                            ? " · Cambio de marca"
                            : " · Equivalente"
                          : ""}
                        {pending ? " · Por cotizar / Pendiente" : ""}
                        {delivery ? <div className="text-xs text-slate-600">{delivery}</div> : null}
                      </td>
                      <td className="vq-tabular px-2 py-2">
                        {pending ? "—" : `${line.quoted_qty} ${line.quoted_uom}`}
                      </td>
                      <td className="px-2 py-2">
                        {pending ? "—" : <MoneyCell amount={line.unit_net_price} currency={data.quote.currency} />}
                      </td>
                      <td className="px-2 py-2">
                        {pending ? "—" : <MoneyCell amount={line.line_total} currency={data.quote.currency} />}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
        <div className="mt-4 ml-auto w-full max-w-72 space-y-1 text-sm">
          <div className="flex justify-between">
            <span>Subtotal</span>
            <MoneyCell amount={data.totals.subtotal} currency={data.totals.currency} />
          </div>
          <div className="flex justify-between">
            <span>IVA (16%)</span>
            <MoneyCell amount={data.totals.iva_amount} currency={data.totals.currency} />
          </div>
          <div className="flex justify-between font-semibold">
            <span>Total</span>
            <MoneyCell amount={data.totals.grand_total} currency={data.totals.currency} />
          </div>
        </div>
        <p className="mt-4 text-sm font-medium">{importeConLetra(data.totals.grand_total, data.quote.currency)}</p>
        {data.totals.has_copper_indexed_lines ? (
          <p className="mt-3 text-xs text-slate-600">
            Los precios de cables y conductores de cobre están sujetos a variación diaria del metal y tipo de
            cambio; vigencia máxima de 24 a 48 horas.
          </p>
        ) : null}
        {data.totals.has_equivalent_lines ? (
          <p className="mt-2 text-xs text-slate-600">
            Las partidas marcadas como Equivalente son referencias comerciales sugeridas; no se garantiza
            cumplimiento NOM-001-SEDE / UVIE ni compatibilidad física de montaje sin validación previa del
            ingeniero responsable de obra.
          </p>
        ) : null}
        <p className="mt-2 text-xs text-slate-600">
          Documento informativo de cotización. La facturación electrónica CFDI 4.0 se emitirá desde el ERP al
          confirmar orden de compra.
        </p>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-panel">
        <h3 className="font-semibold">Resumen para WhatsApp</h3>
        <p className="text-xs text-slate-500">
          {data.quote.status === "LOST"
            ? "Esta cotización se perdió; el mensaje queda solo para consulta."
            : !approved
              ? "Esta cotización no está aprobada. Revisa las excepciones y apruébala para poder copiar el mensaje al comprador."
              : data.quote.pdf_url
                ? "Copia el mensaje, pégalo en WhatsApp y adjunta el PDF que descargaste. VoltQuote no lo envía automáticamente."
                : "Descarga el PDF para adjuntarlo tú en WhatsApp junto con este mensaje. VoltQuote no lo envía automáticamente."}
        </p>
        <textarea
          className="mt-2 h-72 w-full rounded-lg border border-slate-300 p-2 font-mono text-xs"
          readOnly
          aria-label="Mensaje de WhatsApp para el comprador"
          value={data.whatsapp_summary ?? ""}
        />
        {copyError ? (
          <div className="mt-2">
            <AlertBanner>{copyError}</AlertBanner>
          </div>
        ) : null}
        <ActionButton
          variant="secondary"
          className="mt-2"
          disabled={!approved || !data.whatsapp_summary}
          onClick={async () => {
            if (!data.whatsapp_summary) {
              setCopyError("No hay resumen de WhatsApp para copiar");
              return;
            }
            try {
              await navigator.clipboard.writeText(data.whatsapp_summary);
              setCopied(true);
              setCopyError(null);
            } catch {
              setCopied(false);
              setCopyError("No se pudo copiar el resumen. Copia el texto manualmente.");
            }
          }}
        >
          {copied ? "Copiado" : "Copiar resumen para WhatsApp"}
        </ActionButton>
      </section>
    </main>
  );
}
