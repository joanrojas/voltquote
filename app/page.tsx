"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useMemo, useState } from "react";
import { api, newIdempotencyKey } from "@/lib/api-client";
import { formatMxn } from "@/lib/money";
import type { RfqListItem, RfqWorkspaceResponse } from "@/lib/types";

interface GoldenItem {
  id: string;
  title: string;
  channel: string;
  source_kind: string;
  line_count: number;
}

function slaLabel(receivedAt: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(receivedAt).getTime()) / 60000));
  if (minutes < 60) return `Recibida hace ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return `Recibida hace ${hours} h`;
}

export default function IntakeQueuePage() {
  const queryClient = useQueryClient();
  const [paste, setPaste] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [goldenId, setGoldenId] = useState("GOLD-TRAP-01");
  const [notice, setNotice] = useState<string | null>(null);

  const inbox = useQuery({
    queryKey: ["rfqs"],
    queryFn: () => api<{ items: RfqListItem[] }>("/api/rfqs"),
  });
  const goldens = useQuery({
    queryKey: ["golden"],
    queryFn: () => api<{ items: GoldenItem[] }>("/api/sandbox/golden"),
  });

  const create = useMutation({
    mutationFn: async (payload: { golden_rfq_id?: string; pasted_text?: string; files?: File[] }) => {
      if (payload.files?.length) {
        const form = new FormData();
        payload.files.forEach((file) => form.append("files", file));
        if (payload.pasted_text) form.append("pasted_text", payload.pasted_text);
        return api<RfqWorkspaceResponse>("/api/rfqs", {
          method: "POST",
          headers: { "Idempotency-Key": newIdempotencyKey() },
          body: form,
        });
      }
      return api<RfqWorkspaceResponse>("/api/rfqs", {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey() },
        body: JSON.stringify(payload),
      });
    },
    onSuccess: async (workspace) => {
      setNotice(`RFQ ${workspace.quote.folio} creada`);
      await queryClient.invalidateQueries({ queryKey: ["rfqs"] });
      window.location.href = `/rfqs/${workspace.rfq.id}`;
    },
    onError: (error: Error) => {
      setNotice(error.message || "No se pudo crear la RFQ");
    },
  });

  const items = inbox.data?.items ?? [];
  const counts = useMemo(
    () => ({
      total: items.length,
      review: items.filter((i) => i.rfq.status === "IN_REVIEW").length,
    }),
    [items],
  );

  return (
    <main className="mx-auto grid max-w-[1600px] gap-4 px-4 py-5 lg:grid-cols-[320px_1fr]">
      <aside className="space-y-4">
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Nueva cotización</h2>
          <p className="mt-1 text-sm text-slate-600">Arrastra Excel/CSV o pega un chat de WhatsApp / correo.</p>
          <label
            className={`mt-3 flex h-28 cursor-pointer items-center justify-center rounded-lg border-2 border-dashed text-sm ${
              dragOver ? "border-orange-500 bg-orange-50" : "border-slate-300 bg-slate-50"
            }`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              const files = [...e.dataTransfer.files];
              if (files.length) create.mutate({ files });
            }}
          >
            <input
              type="file"
              className="hidden"
              multiple
              accept=".xlsx,.xls,.csv,.pdf,.jpg,.jpeg,.png"
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                if (files.length) create.mutate({ files });
              }}
            />
            Soltar archivos o hacer clic
          </label>
          <textarea
            className="mt-3 h-28 w-full rounded-lg border border-slate-300 p-2 text-sm"
            placeholder="Pega aquí el BOM o el mensaje del cliente…"
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
          />
          <button
            className="mt-2 w-full rounded-lg bg-ink-950 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
            disabled={!paste.trim() || create.isPending}
            onClick={() => create.mutate({ pasted_text: paste })}
          >
            {create.isPending ? "Creando cotización…" : "Crear desde texto"}
          </button>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Golden RFQ Sandbox</h2>
          <select
            className="mt-3 w-full rounded-lg border border-slate-300 p-2 text-sm"
            value={goldenId}
            onChange={(e) => setGoldenId(e.target.value)}
          >
            {(goldens.data?.items ?? []).map((item) => (
              <option key={item.id} value={item.id}>
                {item.id} · {item.title}
              </option>
            ))}
          </select>
          <button
            className="mt-2 w-full rounded-lg bg-copper-500 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
            disabled={create.isPending}
            onClick={() => create.mutate({ golden_rfq_id: goldenId })}
          >
            {create.isPending ? "Cargando Golden RFQ…" : "Cargar Golden RFQ"}
          </button>
        </section>
        {notice ? <p className="text-sm text-slate-700">{notice}</p> : null}
        {create.error ? <p className="text-sm text-rose-700">{(create.error as Error).message}</p> : null}
        {inbox.error ? <p className="text-sm text-rose-700">{(inbox.error as Error).message}</p> : null}
      </aside>

      <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div>
            <h2 className="text-lg font-semibold">Bandeja de RFQs</h2>
            <p className="text-sm text-slate-500">
              {counts.total} solicitudes · {counts.review} en revisión
            </p>
          </div>
        </div>
        <div className="overflow-auto">
          <table className="min-w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-3 py-2">Folio</th>
                <th className="px-3 py-2">Cliente / título</th>
                <th className="px-3 py-2">Canal</th>
                <th className="px-3 py-2">Líneas</th>
                <th className="px-3 py-2">Total est.</th>
                <th className="px-3 py-2">SLA</th>
                <th className="px-3 py-2">Semáforo</th>
                <th className="px-3 py-2">Estado</th>
              </tr>
            </thead>
            <tbody>
              {inbox.isLoading ? (
                <tr>
                  <td className="px-3 py-6 text-slate-500" colSpan={8}>
                    Cargando sandbox (2,500 SKUs / Golden RFQs)…
                  </td>
                </tr>
              ) : (
                items.map((item) => (
                  <tr key={item.rfq.id} className="border-t border-slate-100 hover:bg-orange-50/40">
                    <td className="px-3 py-2 font-mono text-xs">
                      <Link className="text-copper-600 underline" href={`/rfqs/${item.rfq.id}`}>
                        {item.folio}
                      </Link>
                    </td>
                    <td className="px-3 py-2">
                      <div className="font-medium">{item.customer_name}</div>
                      <div className="text-xs text-slate-500">{item.title}</div>
                    </td>
                    <td className="px-3 py-2">{item.rfq.channel}</td>
                    <td className="px-3 py-2">{item.line_count}</td>
                    <td className="px-3 py-2">
                      {item.estimated_total_mxn !== null ? formatMxn(item.estimated_total_mxn) : "—"}
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-500">{slaLabel(item.rfq.received_at)}</td>
                    <td className="px-3 py-2 text-xs">
                      <span className="traffic-red rounded px-1">{item.traffic.red}</span>{" "}
                      <span className="traffic-yellow rounded px-1">{item.traffic.yellow}</span>{" "}
                      <span className="traffic-green rounded px-1">{item.traffic.green}</span>
                    </td>
                    <td className="px-3 py-2">{item.rfq.status}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
