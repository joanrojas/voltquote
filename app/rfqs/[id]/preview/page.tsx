"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { api, newIdempotencyKey } from "@/lib/api-client";
import { requiresNomDisclaimer } from "@/lib/exception-review";
import { formatMxn, importeConLetra } from "@/lib/money";
import type { RfqWorkspaceResponse } from "@/lib/types";
import { ErpOrderPanel } from "@/components/erp-order-panel";
import { LostSaleCapture } from "@/components/LostSaleModal";

export default function QuotePreviewPage() {
  const params = useParams<{ id: string }>();
  const rfqId = params.id;
  const [copied, setCopied] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfOk, setPdfOk] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);

  const workspace = useQuery({
    queryKey: ["rfq", rfqId],
    queryFn: () => api<RfqWorkspaceResponse>(`/api/rfqs/${rfqId}`),
  });

  const data = workspace.data;
  if (workspace.isLoading) return <main className="p-6">Cargando vista previa…</main>;
  if (workspace.error || !data) {
    return (
      <main className="p-6 text-rose-700">
        {(workspace.error as Error | undefined)?.message ?? "RFQ no encontrada"}
      </main>
    );
  }

  const approved =
    data.quote.status === "APPROVED" || data.quote.status === "SENT" || data.quote.status === "WON";

  async function downloadPdf() {
    setPdfError(null);
    setPdfBusy(true);
    try {
      const response = await fetch(`/api/rfqs/${rfqId}/export/pdf`, {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey() },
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
      const a = document.createElement("a");
      a.href = url;
      a.download = `${data?.quote.folio ?? "cotizacion"}.pdf`;
      a.click();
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
      <div className="flex items-center justify-between">
        <div>
          <div className="flex gap-3 text-sm">
            <Link href="/" className="text-copper-600 underline">
              Bandeja
            </Link>
            <Link href={`/rfqs/${rfqId}`} className="text-copper-600 underline">
              Volver al workspace
            </Link>
          </div>
          <h2 className="text-2xl font-semibold">
            {data.quote.folio} · {data.quote.status}
          </h2>
          <p className="text-sm text-slate-500">
            Borrador → Aprobada → Enviada → Ganada / Perdida
          </p>
        </div>
        <div className="flex gap-2">
          <button
            className="rounded bg-ink-950 px-3 py-2 text-sm text-white disabled:opacity-40"
            disabled={!approved || pdfBusy}
            onClick={() => void downloadPdf()}
          >
            {pdfBusy ? "Generando PDF…" : "Descargar PDF"}
          </button>
        </div>
      </div>

      {!approved ? (
        <p className="rounded border border-amber-200 bg-amber-50 p-3 text-sm">
          La exportación oficial se habilita después de Aprobar y Generar Cotización. Esta vista usa los
          totales calculados por el servidor.
        </p>
      ) : null}
      {pdfError ? <p className="rounded border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{pdfError}</p> : null}
      {pdfOk ? <p className="text-sm text-emerald-700">PDF descargado correctamente.</p> : null}

      <ErpOrderPanel rfqId={rfqId} workspace={data} onChanged={() => workspace.refetch()} />

      <LostSaleCapture rfqId={rfqId} workspace={data} onChanged={() => workspace.refetch()} />

      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <p className="text-xs uppercase tracking-wide text-slate-500">{data.distributor.legal_name}</p>
        <h3 className="text-xl font-semibold">Cotización {data.quote.folio}</h3>
        <p className="text-sm text-slate-600">
          {data.customer?.legal_name} · RFC {data.customer?.rfc} · Vigencia {data.quote.valid_until}
        </p>
        <p className="mt-2 text-sm">
          Moneda: {data.quote.currency} · Tipo de cambio aplicado: ${data.totals.fx_rate_applied} MXN/USD
        </p>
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
                return (
              <tr key={line.id} className="border-t">
                <td className="px-2 py-2">{line.line_number}</td>
                <td className="px-2 py-2">{line.sku?.erp_code ?? "—"}</td>
                <td className="px-2 py-2">
                  {line.sku?.raw_description ?? line.raw_text}
                  {requiresNomDisclaimer(line)
                    ? line.match_type === "MANUAL"
                      ? " · Cambio de marca"
                      : " · Equivalente"
                    : ""}
                  {pending ? " · Por cotizar / Pendiente" : ""}
                </td>
                <td className="px-2 py-2">
                  {pending ? "—" : `${line.quoted_qty} ${line.quoted_uom}`}
                </td>
                <td className="px-2 py-2">{pending ? "—" : formatMxn(line.unit_net_price)}</td>
                <td className="px-2 py-2">{pending ? "—" : formatMxn(line.line_total)}</td>
              </tr>
                );
              })}
          </tbody>
        </table>
        <div className="mt-4 ml-auto w-72 space-y-1 text-sm">
          <div className="flex justify-between">
            <span>Subtotal</span>
            <span>{formatMxn(data.totals.subtotal)}</span>
          </div>
          <div className="flex justify-between">
            <span>IVA (16%)</span>
            <span>{formatMxn(data.totals.iva_amount)}</span>
          </div>
          <div className="flex justify-between font-semibold">
            <span>Total</span>
            <span>{formatMxn(data.totals.grand_total)}</span>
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

      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h3 className="font-semibold">Resumen para WhatsApp</h3>
        <p className="text-xs text-slate-500">
          Copia este resumen y pégalo en WhatsApp. VoltQuote no envía el mensaje automáticamente.
        </p>
        <textarea
          className="mt-2 h-48 w-full rounded border p-2 font-mono text-xs"
          readOnly
          value={
            pdfError
              ? (data.whatsapp_summary ?? "").replace(
                  "Adjuntamos PDF con el desglose completo. Quedamos atentos para confirmar pedido.",
                  "Quedamos atentos para confirmar pedido.",
                ) || "Aprueba la cotización para generar el resumen determinístico de WhatsApp."
              : data.whatsapp_summary ??
                "Aprueba la cotización para generar el resumen determinístico de WhatsApp."
          }
        />
        <button
          className="mt-2 rounded bg-emerald-700 px-3 py-2 text-sm text-white disabled:opacity-40"
          disabled={!data.whatsapp_summary}
          onClick={async () => {
            if (!data.whatsapp_summary) return;
            await navigator.clipboard.writeText(data.whatsapp_summary);
            setCopied(true);
          }}
        >
          {copied ? "Copiado" : "Copiar resumen para WhatsApp"}
        </button>
      </section>
    </main>
  );
}
