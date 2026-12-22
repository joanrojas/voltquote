"use client";

import { ErpOrderPanel } from "@/components/erp-order-panel";
import { LostSaleCapture } from "@/components/LostSaleModal";
import { MoneyCell } from "@/components/ui/money-cell";
import { StatusBadge } from "@/components/ui/status-badge";
import { copperTtlLabel, formatPct } from "@/lib/money";
import type { RfqWorkspaceResponse } from "@/lib/types";
import { QuoteRevisionPanel } from "./quote-revision-panel";
import { oldestCopperAgeHours } from "./workbench-utils";

export function TotalsPanel({
  rfqId,
  data,
  onChanged,
}: {
  rfqId: string;
  data: RfqWorkspaceResponse;
  onChanged: () => Promise<unknown> | unknown;
}) {
  const copperAge = oldestCopperAgeHours(data.quote_lines);
  const copperLabel = copperTtlLabel(copperAge, data.distributor.copper_ttl_hours);

  return (
    <aside className="w-full shrink-0 space-y-3 overflow-auto border-t border-slate-200 bg-white p-4 lg:w-[280px] lg:border-l lg:border-t-0">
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
          Tipo de cambio aplicado: ${data.totals.fx_rate_applied} MXN/USD. Los importes vienen del motor de precios.
        </p>
        {copperLabel ? (
          <div className="mt-2">
            <StatusBadge
              tone={copperAge !== null && copperAge > data.distributor.copper_ttl_hours ? "sla-warn" : "sla-ok"}
            >
              {copperLabel}
            </StatusBadge>
          </div>
        ) : null}
      </section>
      <LostSaleCapture rfqId={rfqId} workspace={data} onChanged={onChanged} />
      <QuoteRevisionPanel data={data} />
      <ErpOrderPanel rfqId={rfqId} workspace={data} onChanged={onChanged} />
    </aside>
  );
}
