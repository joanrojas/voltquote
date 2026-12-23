"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { AlertBanner, EmptyState } from "@/components/ui/feedback";
import { MoneyCell } from "@/components/ui/money-cell";
import { TableSkeleton } from "@/components/ui/skeleton";
import { StatusBadge, type StatusBadgeTone } from "@/components/ui/status-badge";
import { api } from "@/lib/api-client";
import { requestTitle } from "@/lib/plain-copy";
import {
  formatElapsed,
  validityLabel,
  type FollowUpItem,
  type FollowUpResponse,
  type ValidityState,
} from "@/lib/follow-up";

const VALIDITY_TONE: Record<ValidityState, StatusBadgeTone> = {
  VIGENTE: "neutral",
  POR_VENCER: "sla-warn",
  VENCIDA: "sla-breach",
};

export function FollowUpList({ customerId, project }: { customerId: string; project: string }) {
  const followUp = useQuery({
    queryKey: ["rfqs", "follow-up", customerId, project],
    queryFn: () => {
      const params = new URLSearchParams();
      if (customerId) params.set("customer_id", customerId);
      if (project) params.set("project", project);
      return api<FollowUpResponse>(`/api/follow-up?${params}`);
    },
    refetchOnMount: "always",
    refetchInterval: 60_000,
  });

  return (
    <div data-testid="follow-up-list">
      {followUp.error ? (
        <div className="px-4 py-3">
          <AlertBanner>{(followUp.error as Error).message}</AlertBanner>
        </div>
      ) : null}
      {followUp.isLoading ? <TableSkeleton rows={4} columns={5} /> : null}
      {followUp.data ? <FollowUpTables data={followUp.data} /> : null}
    </div>
  );
}

export function FollowUpTables({ data }: { data: FollowUpResponse }) {
  const now = new Date(data.generated_at);
  if (data.waiting.length === 0 && data.unsent_expiring.length === 0) {
    return (
      <EmptyState
        title="No hay cotizaciones por dar seguimiento."
        detail="Aquí aparecen las enviadas sin respuesta y las aprobadas que están por vencer."
      />
    );
  }
  return (
    <>
      <FollowUpTable
        title="Enviadas sin respuesta"
        detail="La más antigua primero. Ábrela para marcarla como ganada o perdida."
        items={data.waiting}
        now={now}
      />
      <FollowUpTable
        title="Aprobadas sin enviar, vencidas o por vencer"
        detail="Revisa la vigencia antes de enviarlas al comprador."
        items={data.unsent_expiring}
        now={now}
      />
    </>
  );
}

function sinceLabel(item: FollowUpItem, now: Date): string {
  const since = item.sent_at ?? item.approved_at;
  if (!since) return "Sin fecha de envío";
  return `${item.sent_at ? "Enviada" : "Aprobada"} hace ${formatElapsed(now.getTime() - Date.parse(since))}`;
}

function FollowUpTable({
  title,
  detail,
  items,
  now,
}: {
  title: string;
  detail: string;
  items: FollowUpItem[];
  now: Date;
}) {
  if (items.length === 0) return null;
  return (
    <section className="border-b border-slate-100 pb-3" aria-label={title}>
      <div className="px-4 py-3">
        <h3 className="font-semibold">
          {title} ({items.length})
        </h3>
        <p className="text-sm text-slate-500">{detail}</p>
      </div>
      <div className="max-w-full overflow-x-auto">
        <table className="w-full min-w-[680px] text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500">
            <tr>
              <th className="px-3 py-2">Folio</th>
              <th className="px-3 py-2">Comprador</th>
              <th className="px-3 py-2">Total</th>
              <th className="px-3 py-2">Tiempo</th>
              <th className="px-3 py-2">Vigencia</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.rfq_id} className="border-t border-slate-100 hover:bg-orange-50/40">
                <td className="px-3 py-2">
                  <Link
                    className="whitespace-nowrap font-mono text-xs text-copper-600 underline"
                    href={`/rfqs/${item.rfq_id}/preview`}
                  >
                    {item.folio}
                  </Link>
                </td>
                <td className="px-3 py-2">
                  <div className="font-medium">{item.customer_name ?? "Comprador sin identificar"}</div>
                  {item.project_name ? <div className="text-xs text-slate-500">{requestTitle(item.project_name)}</div> : null}
                </td>
                <td className="px-3 py-2">
                  <MoneyCell amount={item.total} currency={item.currency} />
                </td>
                <td className="px-3 py-2 text-xs">{sinceLabel(item, now)}</td>
                <td className="px-3 py-2">
                  <StatusBadge tone={item.validity ? VALIDITY_TONE[item.validity.state] : "neutral"}>
                    {validityLabel(item.validity, now)}
                  </StatusBadge>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
