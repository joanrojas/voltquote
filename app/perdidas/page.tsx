import Link from "next/link";
import { headers } from "next/headers";
import { ApiError } from "@/lib/errors";
import { getLostSalesSummary, type LostSalesSummary } from "@/lib/lost-sales";
import { formatMxnFromCentavos } from "@/lib/money";
import { resolveTenant } from "@/lib/tenant";
import { withDistributorStore } from "@/lib/store";
import { resolveViewerActor } from "@/lib/viewer-identity";

export const dynamic = "force-dynamic";

export default async function PerdidasPage() {
  try {
    const actor = await resolveViewerActor(await headers());
    const tenant = await resolveTenant(actor);
    const summary = await withDistributorStore(tenant.distributor_id, () => getLostSalesSummary(tenant));
    return <LostSalesSummaryView summary={summary} />;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return (
        <main className="mx-auto max-w-3xl px-4 py-10">
          <h2 className="text-2xl font-semibold">Ventas perdidas</h2>
          <p className="mt-3 rounded border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
            Inicia sesión para ver el resumen de pérdidas de tu distribuidora. Solo verás datos de tu empresa.
          </p>
          <Link href="/" className="mt-4 inline-block text-sm text-copper-600 underline">
            Volver a la bandeja
          </Link>
        </main>
      );
    }
    return (
      <main className="mx-auto max-w-3xl px-4 py-10">
        <h2 className="text-2xl font-semibold">Ventas perdidas</h2>
        <p className="mt-3 rounded border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          {error instanceof Error ? error.message : "No se pudo cargar el resumen de pérdidas. Recarga la página."}
        </p>
      </main>
    );
  }
}

function LostSalesSummaryView({ summary }: { summary: LostSalesSummary }) {
  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-6">
      <div>
        <p className="text-xs uppercase tracking-wide text-slate-500">Dueño · visibilidad comercial</p>
        <h2 className="text-2xl font-semibold">Ventas perdidas</h2>
        <p className="mt-1 text-sm text-slate-600">
          Motivos que Microsip, CONTPAQi o Aspel SAE no capturan. Los montos son los de cada cotización al
          registrar la pérdida.
        </p>
        <p className="mt-2 text-lg font-semibold">Total perdido: {formatMxnFromCentavos(summary.total_lost_centavos)}</p>
      </div>

      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h3 className="font-semibold">MXN perdido por motivo</h3>
        <div className="overflow-x-auto">
          <table className="mt-3 min-w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-2 py-2">Motivo</th>
                <th className="px-2 py-2">Eventos</th>
                <th className="px-2 py-2">MXN</th>
              </tr>
            </thead>
            <tbody>
              {summary.by_reason.map((row) => (
                <tr key={row.reason} className="border-t">
                  <td className="px-2 py-2">{row.label}</td>
                  <td className="px-2 py-2">{row.event_count}</td>
                  <td className="px-2 py-2">{formatMxnFromCentavos(row.lost_amount_centavos)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="font-semibold">SKUs que más se pierden por falta de existencia</h3>
          <p className="text-xs text-slate-500">Para Compras: reponer lo que más se pierde por falta de existencia.</p>
          {summary.top_sin_stock_skus.length === 0 ? (
            <p className="mt-3 text-sm text-slate-600">Aún no hay pérdidas por falta de existencia.</p>
          ) : (
            <ol className="mt-3 space-y-2 text-sm">
              {summary.top_sin_stock_skus.map((row) => (
                <li key={row.sku_code} className="flex justify-between rounded border px-3 py-2">
                  <span className="font-mono">{row.sku_code}</span>
                  <span>{formatMxnFromCentavos(row.lost_amount_centavos)}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="font-semibold">Marcas y familias que más se pierden por precio</h3>
          <p className="text-xs text-slate-500">Para revisar las listas donde el motivo es el precio.</p>
          {summary.top_precio_families.length === 0 ? (
            <p className="mt-3 text-sm text-slate-600">Aún no hay pérdidas por precio.</p>
          ) : (
            <ol className="mt-3 space-y-2 text-sm">
              {summary.top_precio_families.map((row) => (
                <li key={`${row.brand}-${row.family}`} className="flex justify-between rounded border px-3 py-2">
                  <span>
                    {row.brand} · {row.family}
                  </span>
                  <span>{formatMxnFromCentavos(row.lost_amount_centavos)}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h3 className="font-semibold">Cierre por comprador</h3>
        {summary.buyers.length === 0 ? (
          <p className="mt-3 text-sm text-slate-600">Aún no hay cotizaciones ganadas o perdidas.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="mt-3 min-w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-2 py-2">Comprador</th>
                  <th className="px-2 py-2">Ganadas</th>
                  <th className="px-2 py-2">Perdidas</th>
                  <th className="px-2 py-2">Tasa de cierre</th>
                  <th className="px-2 py-2">Motivo principal</th>
                </tr>
              </thead>
              <tbody>
                {summary.buyers.map((row) => (
                  <tr key={row.buyer_key} className="border-t">
                    <td className="px-2 py-2">{row.buyer_name}</td>
                    <td className="px-2 py-2">{row.won_count}</td>
                    <td className="px-2 py-2">{row.lost_count}</td>
                    <td className="px-2 py-2">{row.win_rate_pct}%</td>
                    <td className="px-2 py-2">{row.top_loss_reason_label ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
