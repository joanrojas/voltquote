"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { QUOTE_STATUS_LABEL } from "@/components/rfq/workbench-utils";
import { ActionButton } from "@/components/ui/action-button";
import { AlertBanner } from "@/components/ui/feedback";
import { MoneyCell } from "@/components/ui/money-cell";
import { TableSkeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api-client";
import { requestTitle } from "@/lib/plain-copy";
import { buyerPendingLabel, deliveryLabel, isUnpricedLine, lineDescription, substitutionLabel } from "@/lib/quote-output";
import type { QuoteRevisionView } from "@/lib/types";

function dateTime(iso: string): string {
  return new Date(iso).toLocaleString("es-MX", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Mexico_City",
  });
}

function sentLabel(data: QuoteRevisionView): string {
  if (data.sent_at) return dateTime(data.sent_at);
  return data.quote.status === "SENT" ? "Sí, sin fecha registrada" : "No";
}

/** Read-only view of an approved version that a later revision replaced. */
export default function QuoteRevisionPage() {
  const { id, revision } = useParams<{ id: string; revision: string }>();
  const version = useQuery({
    queryKey: ["rfq", id, "revision", revision],
    queryFn: () => api<QuoteRevisionView>(`/api/rfqs/${id}/revisions/${revision}`),
  });

  const data = version.data;
  if (version.isLoading) {
    return (
      <main className="p-6">
        <TableSkeleton rows={6} columns={6} />
      </main>
    );
  }
  if (version.error || !data) {
    return (
      <main className="mx-auto max-w-xl space-y-3 p-6">
        <AlertBanner>{(version.error as Error | undefined)?.message ?? "No se pudo cargar esta versión."}</AlertBanner>
        <ActionButton variant="secondary" onClick={() => void version.refetch()}>
          Reintentar
        </ActionButton>
      </main>
    );
  }

  const facts: Array<[string, string]> = [
    ["Cliente", data.customer_name ?? "Sin identificar"],
    ["Obra", data.project_name ? requestTitle(data.project_name) : "Sin obra"],
    ["Aprobó", data.approved_by_name ?? "Sin identificar"],
    ["Fecha de aprobación", data.quote.approved_at ? dateTime(data.quote.approved_at) : "Sin fecha registrada"],
    ["Enviada", sentLabel(data)],
    ["Reemplazada", dateTime(data.superseded_at)],
  ];

  return (
    <main className="mx-auto max-w-5xl space-y-4 px-4 py-6" data-testid="quote-revision-page">
      <Link href={`/rfqs/${id}`} className="text-sm text-copper-700 underline">
        Ir a la versión vigente ({data.current_label})
      </Link>
      <h2 className="text-2xl font-semibold text-ink-950">
        {data.label} · {QUOTE_STATUS_LABEL[data.quote.status] ?? data.quote.status}
      </h2>
      <AlertBanner tone="info">
        Versión reemplazada por una revisión posterior. Solo consulta: no se puede enviar, ganar ni exportar.
      </AlertBanner>
      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-panel">
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
          {facts.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-slate-500">{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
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
                  const pending = isUnpricedLine(line);
                  const substitution = substitutionLabel(line);
                  const delivery = deliveryLabel(line);
                  return (
                    <tr key={line.id} className="border-t">
                      <td className="vq-tabular px-2 py-2">{line.line_number}</td>
                      <td className="px-2 py-2 font-mono text-xs">{line.sku?.erp_code ?? "—"}</td>
                      <td className="px-2 py-2">
                        {lineDescription(line)}
                        {substitution ? ` · ${substitution}` : ""}
                        {pending ? ` · ${buyerPendingLabel(line)}` : ""}
                        {delivery ? <div className="text-xs text-slate-600">{delivery}</div> : null}
                      </td>
                      <td className="vq-tabular px-2 py-2">{pending ? "—" : `${line.quoted_qty} ${line.quoted_uom}`}</td>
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
        <div className="ml-auto mt-4 w-full max-w-72 space-y-1 text-sm">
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
      </section>
    </main>
  );
}
