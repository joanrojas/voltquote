"use client";

import { ErpOrderPanel } from "@/components/erp-order-panel";
import { LostSaleCapture } from "@/components/LostSaleModal";
import { MoneyCell } from "@/components/ui/money-cell";
import { formatPct } from "@/lib/money";
import type { RfqWorkspaceResponse } from "@/lib/types";
import { QuoteRevisionPanel } from "./quote-revision-panel";

export function TotalsPanel({
  rfqId,
  data,
  onChanged,
}: {
  rfqId: string;
  data: RfqWorkspaceResponse;
  onChanged: () => Promise<unknown> | unknown;
}) {
  const draft = data.quote.status === "DRAFT";

  return (
    // Once approved, the next step lives here, so a phone shows it before the lines.
    <aside
      className={`w-full shrink-0 space-y-3 border-t border-slate-200 bg-white p-4 lg:order-none lg:w-[280px] lg:overflow-auto lg:border-l lg:border-t-0 ${
        draft ? "" : "order-first"
      }`}
    >
      <ErpOrderPanel rfqId={rfqId} workspace={data} onChanged={onChanged} />
      <LostSaleCapture rfqId={rfqId} workspace={data} onChanged={onChanged} />
      <section className="rounded-xl border border-slate-200 bg-slate-50 p-4" data-testid="quote-totals-card">
        <h3 className="text-sm font-semibold text-ink-950">Resumen de cotización</h3>
        <dl className="mt-3 space-y-2 text-sm">
          <div className="flex items-center justify-between gap-3">
            <dt>Subtotal</dt>
            <dd>
              <MoneyCell amount={data.totals.subtotal} currency={data.totals.currency} />
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt>IVA (16%)</dt>
            <dd>
              <MoneyCell amount={data.totals.iva_amount} currency={data.totals.currency} />
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3 font-semibold">
            <dt>Total {data.totals.currency}</dt>
            <dd>
              <MoneyCell amount={data.totals.grand_total} currency={data.totals.currency} />
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3 text-xs text-slate-600">
            <dt>Margen</dt>
            <dd className="vq-tabular">{formatPct(data.totals.overall_margin_pct)}</dd>
          </div>
        </dl>
        <p className="mt-3 text-xs text-slate-600">
          Tipo de cambio aplicado: ${data.totals.fx_rate_applied} MXN/USD.
        </p>
      </section>
      <QuoteRevisionPanel data={data} />
    </aside>
  );
}
