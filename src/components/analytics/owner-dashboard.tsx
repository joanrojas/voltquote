import Link from "next/link";
import type { ReactNode } from "react";
import { StatusBadge, quoteStatusTone } from "@/components/ui/status-badge";
import { DETAIL_ROW_LIMIT, type OwnerAnalytics, type OwnerDashboard, type TopRow } from "@/lib/analytics";
import type { AnalyticsQuery } from "@/lib/analytics-schemas";
import { formatMxnFromCentavos } from "@/lib/money";

const PERIOD_LABELS = [
  ["7d", "7 días"],
  ["30d", "30 días"],
  ["90d", "90 días"],
  ["all", "Todo"],
] as const;

const STATUS_LABEL: Record<string, string> = {
  DRAFT: "Borrador",
  APPROVED: "Aprobada",
  SENT: "Enviada",
  WON: "Ganada",
  LOST: "Perdida",
};

const PANEL = "min-w-0 rounded-xl border border-slate-200 bg-white p-4 shadow-panel";
const LINK = "text-copper-600 underline-offset-2 hover:underline";

/** Keeps the active filters. The open detail is dropped unless `changes` sets one. */
export function dashboardHref(filters: AnalyticsQuery, changes: Partial<AnalyticsQuery> = {}): string {
  const next = { ...filters, detail: undefined, value: undefined, ...changes };
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(next)) {
    if (value) params.set(key, value);
  }
  const query = params.toString();
  return `/tablero${query ? `?${query}` : ""}${next.detail ? "#detalle" : ""}`;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null) return "—";
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Sin fecha";
  return new Intl.DateTimeFormat("es-MX", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "America/Mexico_City",
  }).format(date);
}

function dayFirst(isoDate: string | undefined): string | undefined {
  return isoDate?.split("-").reverse().join("/");
}

/** A native date field follows the browser language, so an English browser would read mm/dd/yyyy. */
function DateField({ name, value, className }: { name: "from" | "to"; value?: string; className: string }) {
  return (
    <input
      name={name}
      defaultValue={dayFirst(value)}
      placeholder="dd/mm/aaaa"
      pattern="\d{1,2}/\d{1,2}/\d{4}"
      title="Escribe la fecha como dd/mm/aaaa"
      maxLength={10}
      autoComplete="off"
      className={`${className} w-32`}
    />
  );
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function OwnerDashboardView({ report, customers }: OwnerDashboard) {
  const { filters, speed, quoted, won, lost } = report;
  const drafts = report.by_status.find((row) => row.status === "DRAFT")!;

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-6" data-testid="tablero">
      <div>
        <p className="text-xs uppercase tracking-wide text-slate-500">Dueño · solo lectura</p>
        <h2 className="text-2xl font-semibold">Tablero del dueño</h2>
        <p className="mt-1 text-sm text-slate-600">
          {plural(report.rfq_count, "solicitud recibida", "solicitudes recibidas")} en el periodo. Las cotizaciones se filtran por
          fecha de recepción y las pérdidas por fecha de registro.
        </p>
        {report.unpriced_count > 0 ? (
          <p className="mt-1 text-sm text-slate-600">
            {plural(report.unpriced_count, "solicitud sin partidas con precio no suma", "solicitudes sin partidas con precio no suman")}{" "}
            a los montos.
          </p>
        ) : null}
        {report.other_currency_count > 0 ? (
          <p className="mt-1 text-sm text-amber-900">
            {plural(report.other_currency_count, "cotización en otra moneda queda", "cotizaciones en otra moneda quedan")}{" "}
            fuera de los indicadores.
          </p>
        ) : null}
      </div>

      <Filters filters={filters} customers={customers} />

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-label="Indicadores">
        <KpiCard
          title="Tiempo medio por cotización"
          value={speed.sample_count === 0 ? "Sin datos" : formatDuration(speed.average_seconds)}
          href={speed.sample_count > 0 ? dashboardHref(filters, { detail: "speed" }) : null}
        >
          <p>De recepción a aprobación.</p>
          <p>
            Muestra: {speed.sample_count} de {speed.sample_count + speed.missing_count} solicitudes con ambas fechas.
          </p>
          {speed.sample_count > 0 ? <p>Mediana: {formatDuration(speed.median_seconds)}.</p> : null}
          {speed.demo_sample_count > 0 ? (
            <p className="text-amber-900">
              {plural(speed.demo_sample_count, "es solicitud de ejemplo", "son solicitudes de ejemplo")}: su recepción es la hora en
              que se cargó la demo.
            </p>
          ) : null}
        </KpiCard>
        <KpiCard
          title="Monto cotizado"
          value={formatMxnFromCentavos(quoted.total_centavos)}
          href={quoted.quote_count > 0 ? dashboardHref(filters, { detail: "quoted" }) : null}
        >
          <p>{plural(quoted.quote_count, "cotización", "cotizaciones")}, IVA incluido.</p>
          <p>Incluye {formatMxnFromCentavos(drafts.total_centavos)} en borrador.</p>
          <p>Margen promedio: {quoted.margin_pct === null ? "sin datos" : `${quoted.margin_pct}%`}.</p>
          {quoted.average_total_centavos !== null ? (
            <p>Promedio por cotización: {formatMxnFromCentavos(quoted.average_total_centavos)}.</p>
          ) : null}
        </KpiCard>
        <KpiCard
          title="Monto ganado"
          value={formatMxnFromCentavos(won.total_centavos)}
          href={won.quote_count > 0 ? dashboardHref(filters, { detail: "status", value: "WON" }) : null}
        >
          <p>{plural(won.quote_count, "cotización ganada", "cotizaciones ganadas")}, IVA incluido.</p>
          <p>Margen ganado: {won.margin_pct === null ? "sin datos" : `${won.margin_pct}%`}.</p>
        </KpiCard>
        <KpiCard
          title="Ventas perdidas"
          value={formatMxnFromCentavos(lost.total_centavos)}
          href={lost.event_count > 0 ? dashboardHref(filters, { detail: "lost" }) : null}
        >
          <p>{plural(lost.event_count, "pérdida registrada", "pérdidas registradas")}.</p>
          <Link href="/perdidas" className={LINK}>
            Abrir Pérdidas
          </Link>
        </KpiCard>
      </section>

      <Detail report={report} />

      <section className="grid gap-4 lg:grid-cols-2">
        <div className={PANEL}>
          <h3 className="font-semibold">Margen por estado</h3>
          <p className="text-xs text-slate-500">
            Margen ponderado por monto, antes de IVA. Total: {quoted.margin_pct === null ? "sin datos" : `${quoted.margin_pct}%`}{" "}
            sobre {plural(quoted.margin_sample_count, "cotización", "cotizaciones")} con costo completo.
          </p>
          <DataTable headers={["Estado", "Cotizaciones", "MXN con IVA", "Margen"]}>
            {report.by_status.map((row) => (
              <tr key={row.status} className="border-t">
                <td className="px-2 py-2">
                  {row.quote_count > 0 ? (
                    <Link href={dashboardHref(filters, { detail: "status", value: row.status })} className={LINK}>
                      {STATUS_LABEL[row.status]}
                    </Link>
                  ) : (
                    STATUS_LABEL[row.status]
                  )}
                </td>
                <NumberCell>{row.quote_count}</NumberCell>
                <NumberCell>{formatMxnFromCentavos(row.total_centavos)}</NumberCell>
                <NumberCell>{row.margin_pct === null ? "—" : `${row.margin_pct}%`}</NumberCell>
              </tr>
            ))}
          </DataTable>
        </div>
        <div className={PANEL}>
          <h3 className="font-semibold">Pérdidas por motivo</h3>
          <p className="text-xs text-slate-500">
            Cotizaciones perdidas con IVA; partidas perdidas antes de IVA, igual que en Pérdidas.
          </p>
          <DataTable headers={["Motivo", "Eventos", "MXN"]}>
            {lost.by_reason.map((row) => (
              <tr key={row.reason} className="border-t">
                <td className="px-2 py-2">
                  {row.event_count > 0 ? (
                    <Link href={dashboardHref(filters, { detail: "lost", value: row.reason })} className={LINK}>
                      {row.label}
                    </Link>
                  ) : (
                    row.label
                  )}
                </td>
                <NumberCell>{row.event_count}</NumberCell>
                <NumberCell>{formatMxnFromCentavos(row.lost_amount_centavos)}</NumberCell>
              </tr>
            ))}
          </DataTable>
        </div>
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <TopTable title="Los 10 SKUs más cotizados" header="SKU" rows={report.top_skus} detail="sku" filters={filters} />
        <TopTable
          title="Las 10 marcas más cotizadas"
          header="Marca"
          rows={report.top_brands}
          detail="brand"
          filters={filters}
        />
      </section>

      <section className={PANEL} data-testid="tablero-no-manejamos">
        <h3 className="font-semibold">Productos pedidos que no vendemos</h3>
        <p className="text-xs text-slate-500">
          Pedidos marcados como No lo manejamos. Solo el producto y cuántas veces se pidió, sin nombres de comprador.
        </p>
        {report.top_not_carried.length === 0 ? (
          <p className="mt-3 text-sm text-slate-600">Nadie ha marcado un producto como no manejado en este periodo.</p>
        ) : (
          <DataTable headers={["Producto", "Pedidos"]}>
            {report.top_not_carried.map((row) => (
              <tr key={row.product} className="border-t">
                <td className="px-2 py-2">{row.product}</td>
                <NumberCell>{row.request_count}</NumberCell>
              </tr>
            ))}
          </DataTable>
        )}
      </section>
    </main>
  );
}

function Filters({ filters, customers }: { filters: AnalyticsQuery; customers: OwnerDashboard["customers"] }) {
  const hasRange = Boolean(filters.from || filters.to);
  const activePeriod = hasRange ? null : (filters.period ?? "all");
  const button = "rounded-lg bg-ink-950 px-3 py-2 text-sm font-medium text-white";
  const field = "mt-1 block rounded-lg border border-slate-300 bg-white p-2 text-sm";
  return (
    <section className={`${PANEL} flex flex-wrap items-end gap-x-6 gap-y-4`} aria-label="Filtros">
      <nav className="flex flex-wrap gap-2" aria-label="Periodo">
        {PERIOD_LABELS.map(([period, label]) => (
          <Link
            key={period}
            href={dashboardHref(filters, { period, from: undefined, to: undefined })}
            aria-current={activePeriod === period ? "true" : undefined}
            className={`rounded-lg px-3 py-2 text-sm ring-1 ring-inset ${
              activePeriod === period ? "bg-ink-950 text-white ring-ink-950" : "bg-white text-slate-700 ring-slate-300"
            }`}
          >
            {label}
          </Link>
        ))}
      </nav>
      <form action="/tablero" className="flex flex-wrap items-end gap-2">
        {filters.customerId ? <input type="hidden" name="customerId" value={filters.customerId} /> : null}
        <label className="text-xs font-medium text-slate-600">
          Desde
          <DateField name="from" value={filters.from} className={field} />
        </label>
        <label className="text-xs font-medium text-slate-600">
          Hasta
          <DateField name="to" value={filters.to} className={field} />
        </label>
        <button type="submit" className={button}>
          Aplicar fechas
        </button>
      </form>
      <form action="/tablero" className="flex min-w-0 flex-wrap items-end gap-2">
        {(["period", "from", "to"] as const).map((name) =>
          filters[name] ? <input key={name} type="hidden" name={name} value={filters[name]} /> : null,
        )}
        <label className="min-w-0 text-xs font-medium text-slate-600">
          Comprador
          <select name="customerId" defaultValue={filters.customerId ?? ""} className={`${field} max-w-full sm:max-w-xs`}>
            <option value="">Todos los compradores</option>
            {customers.map((customer) => (
              <option key={customer.id} value={customer.id}>
                {customer.name}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className={button}>
          Filtrar comprador
        </button>
      </form>
    </section>
  );
}

function KpiCard({
  title,
  value,
  href,
  children,
}: {
  title: string;
  value: string;
  href: string | null;
  children: ReactNode;
}) {
  return (
    <article className={PANEL}>
      <h3 className="text-sm font-medium text-slate-600">{title}</h3>
      <p className="vq-tabular mt-2 break-words text-xl font-semibold text-ink-950">{value}</p>
      <div className="mt-2 space-y-1 text-xs text-slate-600">{children}</div>
      {href ? (
        <Link href={href} className={`mt-3 inline-block text-sm ${LINK}`} aria-label={`Ver solicitudes: ${title}`}>
          Ver solicitudes
        </Link>
      ) : null}
    </article>
  );
}

function detailTitle(report: OwnerAnalytics): string {
  const { kind, value } = report.detail!;
  switch (kind) {
    case "speed":
      return "Solicitudes con tiempo de cotización";
    case "lost": {
      const reason = report.lost.by_reason.find((row) => row.reason === value);
      return reason ? `Pérdidas por motivo: ${reason.label}` : "Solicitudes con ventas perdidas";
    }
    case "sku":
      return `Solicitudes con el SKU ${value}`;
    case "brand":
      return `Solicitudes con la marca ${value}`;
    case "status":
      return `Cotizaciones en estado: ${STATUS_LABEL[value ?? ""]}`;
    default:
      return "Solicitudes cotizadas";
  }
}

function Detail({ report }: { report: OwnerAnalytics }) {
  const { detail, filters } = report;
  if (!detail) return null;
  const isSpeed = detail.kind === "speed";
  const beforeIva = detail.kind === "sku" || detail.kind === "brand";
  const headers = ["Folio", "Comprador", "Estado", detail.kind === "lost" ? "Registrada" : "Recibida"];
  if (isSpeed) headers.push("Tiempo");
  headers.push(beforeIva ? "MXN antes de IVA" : "MXN");
  return (
    <section id="detalle" className={PANEL} data-testid="tablero-detalle">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">{detailTitle(report)}</h3>
        <Link href={dashboardHref(filters)} className={`text-sm ${LINK}`}>
          Cerrar detalle
        </Link>
      </div>
      <p className="text-xs text-slate-500">
        {plural(detail.row_count, "solicitud", "solicitudes")} · {formatMxnFromCentavos(detail.total_centavos)}
        {detail.row_count > DETAIL_ROW_LIMIT ? ` · se muestran las primeras ${DETAIL_ROW_LIMIT}` : ""}
      </p>
      {detail.rows.length === 0 ? (
        <p className="mt-3 text-sm text-slate-600">No hay solicitudes para este detalle con los filtros actuales.</p>
      ) : (
        <DataTable headers={headers}>
          {detail.rows.map((row) => (
            <tr key={row.rfq_id} className="border-t">
              <td className="px-2 py-2">
                {row.folio ? (
                  <Link href={`/rfqs/${row.rfq_id}`} className={`font-mono ${LINK}`}>
                    {row.folio}
                  </Link>
                ) : (
                  <span className="text-slate-500">Solicitud ya no disponible</span>
                )}
              </td>
              <td className="px-2 py-2">{row.customer_name}</td>
              <td className="px-2 py-2">
                {row.status ? (
                  <StatusBadge tone={quoteStatusTone(row.status)}>{STATUS_LABEL[row.status]}</StatusBadge>
                ) : (
                  "—"
                )}
              </td>
              <td className="whitespace-nowrap px-2 py-2">{formatDate(row.date)}</td>
              {isSpeed ? <NumberCell>{formatDuration(row.duration_seconds)}</NumberCell> : null}
              <NumberCell>{formatMxnFromCentavos(row.amount_centavos)}</NumberCell>
            </tr>
          ))}
        </DataTable>
      )}
    </section>
  );
}

function TopTable({
  title,
  header,
  rows,
  detail,
  filters,
}: {
  title: string;
  header: string;
  rows: TopRow[];
  detail: "sku" | "brand";
  filters: AnalyticsQuery;
}) {
  return (
    <div className={PANEL}>
      <h3 className="font-semibold">{title}</h3>
      <p className="text-xs text-slate-500">Por número de cotizaciones. Montos antes de IVA.</p>
      {rows.length === 0 ? (
        <p className="mt-3 text-sm text-slate-600">No hay partidas con precio en este periodo.</p>
      ) : (
        <DataTable headers={[header, "Cotizaciones", "MXN"]}>
          {rows.map((row) => (
            <tr key={row.key} className="border-t">
              <td className="px-2 py-2">
                <Link href={dashboardHref(filters, { detail, value: row.key })} className={LINK}>
                  {row.key}
                </Link>
                {row.label && row.label !== row.key ? (
                  <span className="block text-xs text-slate-500">{row.label}</span>
                ) : null}
              </td>
              <NumberCell>{row.quote_count}</NumberCell>
              <NumberCell>{formatMxnFromCentavos(row.value_centavos)}</NumberCell>
            </tr>
          ))}
        </DataTable>
      )}
    </div>
  );
}

const LEFT_HEADERS = new Set(["Folio", "Comprador", "Estado", "Registrada", "Recibida", "Motivo", "SKU", "Marca"]);

function DataTable({ headers, children }: { headers: string[]; children: ReactNode }) {
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="min-w-full text-left text-sm">
        <thead className="bg-slate-50 text-xs uppercase text-slate-500">
          <tr>
            {headers.map((header) => (
              <th key={header} scope="col" className={`px-2 py-2 ${LEFT_HEADERS.has(header) ? "" : "text-right"}`}>
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function NumberCell({ children }: { children: ReactNode }) {
  return <td className="vq-tabular whitespace-nowrap px-2 py-2 text-right">{children}</td>;
}
