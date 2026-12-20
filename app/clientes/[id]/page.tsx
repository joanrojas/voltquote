"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { api } from "@/lib/api-client";
import { formatMxn } from "@/lib/money";
import type { CustomerDetailView } from "@/lib/types";

const TERMS_LABEL: Record<string, string> = {
  CONTADO: "Contado",
  CREDITO_15D: "Crédito 15 días",
  CREDITO_30D: "Crédito 30 días",
  EN_REVISION: "En revisión",
};

const STATUS_LABEL: Record<string, string> = {
  DRAFT: "Borrador",
  APPROVED: "Aprobada",
  SENT: "Enviada",
  WON: "Ganada",
  LOST: "Perdida",
};

export default function CustomerDetailPage() {
  const params = useParams<{ id: string }>();
  const detail = useQuery({
    queryKey: ["customer", params.id],
    queryFn: () => api<CustomerDetailView>(`/api/customers/${params.id}`),
  });

  if (detail.isLoading) return <main className="p-6 text-slate-600">Cargando comprador…</main>;
  if (detail.error || !detail.data) {
    return (
      <main className="p-6 text-rose-700">
        {(detail.error as Error | undefined)?.message ?? "Comprador no encontrado"}
      </main>
    );
  }

  const data = detail.data;
  const closeLabel =
    data.close_rate === null ? "Sin cierres aún" : `${Math.round(data.close_rate * 100)}% de cierre`;

  return (
    <main className="mx-auto max-w-5xl space-y-4 px-4 py-6">
      <div className="flex gap-3 text-sm">
        <Link href="/clientes" className="text-copper-600 underline">
          Compradores
        </Link>
        <Link href="/" className="text-copper-600 underline">
          Bandeja
        </Link>
      </div>
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-2xl font-semibold">{data.commercial_name}</h2>
        <p className="mt-1 text-sm text-slate-600">
          {TERMS_LABEL[data.commercial_terms]} · Desc. {data.default_discount_pct}% · Tope {data.discount_ceiling_pct}%
          {data.rfc ? ` · RFC ${data.rfc}` : " · RFC pendiente"}
        </p>
        {data.contact_name || data.whatsapp_phone ? (
          <p className="mt-1 text-sm text-slate-600">
            {data.contact_name ?? "Sin contacto"}
            {data.whatsapp_phone ? ` · ${data.whatsapp_phone}` : ""}
          </p>
        ) : null}
        <div className="mt-4 grid gap-2 text-sm sm:grid-cols-3">
          <div className="rounded bg-slate-50 p-3">RFQs: {data.status_breakdown.total}</div>
          <div className="rounded bg-slate-50 p-3">
            Borrador {data.status_breakdown.draft} · Aprobada {data.status_breakdown.approved} · Enviada{" "}
            {data.status_breakdown.sent}
          </div>
          <div className="rounded bg-slate-50 p-3">
            Ganada {data.status_breakdown.won} · Perdida {data.status_breakdown.lost} · {closeLabel}
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-4 py-3">
          <h3 className="font-semibold">RFQs paralelas de este comprador</h3>
        </div>
        {data.rfqs.length === 0 ? (
          <p className="px-4 py-6 text-sm text-slate-500">Este comprador aún no tiene RFQs.</p>
        ) : (
          <table className="min-w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-3 py-2">Folio</th>
                <th className="px-3 py-2">Obra</th>
                <th className="px-3 py-2">Líneas</th>
                <th className="px-3 py-2">Total</th>
                <th className="px-3 py-2">Estado</th>
              </tr>
            </thead>
            <tbody>
              {data.rfqs.map((item) => (
                <tr key={item.rfq.id} className="border-t">
                  <td className="px-3 py-2">
                    <Link className="text-copper-700 underline" href={`/rfqs/${item.rfq.id}`}>
                      {item.folio}
                    </Link>
                  </td>
                  <td className="px-3 py-2">{item.project_name ?? "—"}</td>
                  <td className="px-3 py-2">{item.line_count}</td>
                  <td className="px-3 py-2">
                    {item.estimated_total_mxn !== null ? formatMxn(item.estimated_total_mxn) : "—"}
                  </td>
                  <td className="px-3 py-2">{STATUS_LABEL[item.quote_status] ?? item.quote_status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </main>
  );
}
