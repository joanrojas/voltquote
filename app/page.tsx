"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useMemo, useState } from "react";
import { api, newIdempotencyKey } from "@/lib/api-client";
import { inboxItemHasExceptions } from "@/lib/exception-review";
import { copperTtlLabel, formatMxn } from "@/lib/money";
import type { CustomerView, RfqListItem, RfqWorkspaceResponse } from "@/lib/types";
import { CLIENT_UPLOAD_GUARD_BYTES, UNSUPPORTED_RFQ_UPLOAD_MESSAGE } from "@/lib/upload-limits";

interface GoldenItem {
  id: string;
  title: string;
  channel: string;
  source_kind: string;
  line_count: number;
}

const STATUS_FILTERS = [
  ["", "Cualquier estado"],
  ["DRAFT", "Borrador"],
  ["APPROVED", "Aprobada"],
  ["SENT", "Enviada"],
  ["WON", "Ganada"],
  ["LOST", "Perdida"],
] as const;

const STATUS_LABEL: Record<string, string> = {
  DRAFT: "Borrador",
  APPROVED: "Aprobada",
  SENT: "Enviada",
  WON: "Ganada",
  LOST: "Perdida",
};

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
  const [customerId, setCustomerId] = useState("");
  const [projectName, setProjectName] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [inboxView, setInboxView] = useState<"exceptions" | "all">("exceptions");
  const [buyerFilter, setBuyerFilter] = useState("");
  const [obraQuery, setObraQuery] = useState("");
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickName, setQuickName] = useState("");
  const [quickRfc, setQuickRfc] = useState("");
  const [quickTerms, setQuickTerms] = useState("CONTADO");
  const [quickDiscount, setQuickDiscount] = useState("4");
  const [quickContact, setQuickContact] = useState("");
  const [quickPhone, setQuickPhone] = useState("");

  const customers = useQuery({
    queryKey: ["customers"],
    queryFn: () => api<{ items: CustomerView[] }>("/api/customers"),
  });

  const inboxParams = useMemo(() => {
    const params = new URLSearchParams();
    if (statusFilter) params.set("quote_status", statusFilter);
    if (buyerFilter) params.set("customer_id", buyerFilter);
    if (obraQuery.trim()) params.set("project", obraQuery.trim());
    const qs = params.toString();
    return qs ? `/api/rfqs?${qs}` : "/api/rfqs";
  }, [buyerFilter, obraQuery, statusFilter]);

  const inbox = useQuery({
    queryKey: ["rfqs", statusFilter, buyerFilter, obraQuery],
    queryFn: () => api<{ items: RfqListItem[] }>(inboxParams),
  });
  const goldens = useQuery({
    queryKey: ["golden"],
    queryFn: () => api<{ items: GoldenItem[] }>("/api/sandbox/golden"),
  });

  const createCustomer = useMutation({
    mutationFn: () =>
      api<CustomerView>("/api/customers", {
        method: "POST",
        body: JSON.stringify({
          commercial_name: quickName,
          rfc: quickRfc || null,
          commercial_terms: quickTerms,
          default_discount_pct: Number(quickDiscount),
          contact_name: quickContact || null,
          whatsapp_phone: quickPhone || null,
        }),
      }),
    onSuccess: async (created) => {
      setCustomerId(created.id);
      setQuickOpen(false);
      setQuickName("");
      setNotice(`Comprador ${created.commercial_name} creado`);
      await queryClient.invalidateQueries({ queryKey: ["customers"] });
    },
    onError: (error: Error) => {
      setNotice(error.message || "No se pudo crear el comprador");
    },
  });

  const create = useMutation({
    mutationFn: async (payload: { golden_rfq_id?: string; pasted_text?: string; files?: File[] }) => {
      if (payload.files?.length) {
        const unsupported = payload.files.find((file) => !/\.(xlsx|csv)$/i.test(file.name));
        if (unsupported) {
          throw new Error(UNSUPPORTED_RFQ_UPLOAD_MESSAGE);
        }
        const oversized = payload.files.find((file) => file.size > CLIENT_UPLOAD_GUARD_BYTES);
        if (oversized) {
          throw new Error(
            `El archivo ${oversized.name} supera 4 MB. Reduce el Excel/CSV o pega el texto; el servidor acepta hasta 5 MB.`,
          );
        }
        const form = new FormData();
        payload.files.forEach((file) => form.append("files", file));
        if (payload.pasted_text) form.append("pasted_text", payload.pasted_text);
        if (customerId) form.append("customer_id", customerId);
        if (projectName.trim()) form.append("project_name", projectName.trim());
        return api<RfqWorkspaceResponse>("/api/rfqs", {
          method: "POST",
          headers: { "Idempotency-Key": newIdempotencyKey() },
          body: form,
        });
      }
      return api<RfqWorkspaceResponse>("/api/rfqs", {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey() },
        body: JSON.stringify({
          ...payload,
          customer_id: customerId || undefined,
          project_name: projectName.trim() || undefined,
        }),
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
  const visibleItems = useMemo(
    () => (inboxView === "all" ? items : items.filter((item) => inboxItemHasExceptions(item.traffic))),
    [inboxView, items],
  );
  const counts = useMemo(
    () => ({
      total: visibleItems.length,
      review: visibleItems.filter((i) => i.quote_status === "DRAFT").length,
      hidden: items.length - visibleItems.length,
    }),
    [items.length, visibleItems],
  );

  return (
    <main className="mx-auto grid max-w-[1600px] gap-4 px-4 py-5 lg:grid-cols-[320px_1fr]">
      <aside className="space-y-4">
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Nueva cotización</h2>
          <p className="mt-1 text-sm text-slate-600">
            Arrastra Excel .xlsx o CSV (máx. 4 MB) o pega un chat de WhatsApp / correo. PDF, imágenes y .xls aún no se
            extraen aquí.
          </p>
          <label className="mt-3 block text-xs font-medium text-slate-600">Comprador</label>
          <select
            className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm"
            value={customerId}
            onChange={(e) => setCustomerId(e.target.value)}
          >
            <option value="">Cliente predeterminado del sandbox</option>
            {(customers.data?.items ?? []).map((customer) => (
              <option key={customer.id} value={customer.id}>
                {customer.commercial_name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="mt-2 text-sm text-copper-700 underline"
            onClick={() => setQuickOpen((open) => !open)}
          >
            {quickOpen ? "Cerrar alta rápida" : "Alta rápida de comprador"}
          </button>
          {quickOpen ? (
            <div className="mt-2 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-2">
              <input
                className="w-full rounded border px-2 py-1 text-sm"
                placeholder="Nombre comercial"
                value={quickName}
                onChange={(e) => setQuickName(e.target.value)}
              />
              <input
                className="w-full rounded border px-2 py-1 text-sm"
                placeholder="RFC (opcional)"
                value={quickRfc}
                onChange={(e) => setQuickRfc(e.target.value)}
              />
              <select
                className="w-full rounded border px-2 py-1 text-sm"
                value={quickTerms}
                onChange={(e) => setQuickTerms(e.target.value)}
              >
                <option value="CONTADO">Contado</option>
                <option value="CREDITO_15D">Crédito 15 días</option>
                <option value="CREDITO_30D">Crédito 30 días</option>
                <option value="EN_REVISION">En revisión</option>
              </select>
              <input
                className="w-full rounded border px-2 py-1 text-sm"
                placeholder="Descuento predeterminado %"
                value={quickDiscount}
                onChange={(e) => setQuickDiscount(e.target.value)}
              />
              <input
                className="w-full rounded border px-2 py-1 text-sm"
                placeholder="Contacto (opcional)"
                value={quickContact}
                onChange={(e) => setQuickContact(e.target.value)}
              />
              <input
                className="w-full rounded border px-2 py-1 text-sm"
                placeholder="WhatsApp (opcional)"
                value={quickPhone}
                onChange={(e) => setQuickPhone(e.target.value)}
              />
              <button
                className="w-full rounded bg-ink-950 px-3 py-1.5 text-sm text-white disabled:opacity-50"
                disabled={!quickName.trim() || createCustomer.isPending}
                onClick={() => createCustomer.mutate()}
              >
                {createCustomer.isPending ? "Guardando comprador…" : "Guardar comprador"}
              </button>
              {createCustomer.error ? (
                <p className="text-xs text-rose-700">{(createCustomer.error as Error).message}</p>
              ) : null}
            </div>
          ) : null}
          <label className="mt-3 block text-xs font-medium text-slate-600">Obra / Proyecto</label>
          <input
            className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm"
            placeholder="Ej. Nave Apodaca etapa 2"
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
          />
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
              accept=".xlsx,.csv"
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
        {create.error ? (
          <p className="text-sm text-rose-700" role="alert">
            {(create.error as Error).message}
          </p>
        ) : null}
        {inbox.error ? (
          <p className="text-sm text-rose-700" role="alert">
            {(inbox.error as Error).message}
          </p>
        ) : null}
        {customers.error ? (
          <p className="text-sm text-rose-700" role="alert">
            {(customers.error as Error).message}
          </p>
        ) : null}
      </aside>

      <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
          <div>
            <h2 className="text-lg font-semibold">Bandeja de RFQs</h2>
            <p className="text-sm text-slate-500">
              {counts.total} {counts.total === 1 ? "solicitud" : "solicitudes"} · {counts.review} en borrador
              {inboxView === "exceptions" ? " · solo excepciones (Rojo, Amarillo, Por Cotizar)" : ""}
            </p>
          </div>
          <Link href="/clientes" className="text-sm text-copper-700 underline">
            Directorio de compradores
          </Link>
        </div>
        <div className="flex flex-wrap gap-2 border-b border-slate-100 px-4 py-3 text-xs">
          <button
            className={`rounded px-2 py-1 ${inboxView === "exceptions" ? "bg-ink-950 text-white" : "bg-slate-100"}`}
            onClick={() => setInboxView("exceptions")}
          >
            Excepciones
          </button>
          <button
            className={`rounded px-2 py-1 ${inboxView === "all" ? "bg-ink-950 text-white" : "bg-slate-100"}`}
            onClick={() => setInboxView("all")}
          >
            Todos
          </button>
          {STATUS_FILTERS.map(([value, label]) => (
            <button
              key={label}
              className={`rounded px-2 py-1 ${statusFilter === value ? "bg-ink-950 text-white" : "bg-slate-100"}`}
              onClick={() => setStatusFilter(value)}
            >
              {label}
            </button>
          ))}
          <select
            className="rounded border border-slate-300 px-2 py-1"
            value={buyerFilter}
            onChange={(e) => setBuyerFilter(e.target.value)}
            aria-label="Comprador"
          >
            <option value="">Comprador: todos</option>
            {(customers.data?.items ?? []).map((customer) => (
              <option key={customer.id} value={customer.id}>
                {customer.commercial_name}
              </option>
            ))}
          </select>
          <input
            className="min-w-[180px] flex-1 rounded border border-slate-300 px-2 py-1"
            placeholder="Buscar Obra / Proyecto"
            value={obraQuery}
            onChange={(e) => setObraQuery(e.target.value)}
          />
        </div>
        <div className="overflow-auto">
          <table className="min-w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-3 py-2">Folio</th>
                <th className="px-3 py-2">Comprador</th>
                <th className="px-3 py-2">Obra</th>
                <th className="px-3 py-2">Líneas</th>
                <th className="px-3 py-2">Total MXN</th>
                <th className="px-3 py-2">Cobre 48h</th>
                <th className="px-3 py-2">SLA</th>
                <th className="px-3 py-2">Semáforo</th>
                <th className="px-3 py-2">Estado</th>
              </tr>
            </thead>
            <tbody>
              {inbox.isLoading ? (
                <tr>
                  <td className="px-3 py-6 text-slate-500" colSpan={9}>
                    Cargando sandbox (2,500 SKUs / Golden RFQs)…
                  </td>
                </tr>
              ) : visibleItems.length === 0 ? (
                <tr>
                  <td className="px-3 py-6 text-slate-500" colSpan={9}>
                    {inboxView === "exceptions"
                      ? "No hay RFQs con excepciones. Cambia a Todos para ver las cotizaciones en verde, o ajusta estado, comprador u obra."
                      : "No hay RFQs con esos filtros. Cambia el estado, el comprador o la obra."}
                  </td>
                </tr>
              ) : (
                visibleItems.map((item) => (
                  <tr key={item.rfq.id} className="border-t border-slate-100 hover:bg-orange-50/40">
                    <td className="px-3 py-2 font-mono text-xs">
                      <Link className="text-copper-600 underline" href={`/rfqs/${item.rfq.id}`}>
                        {item.folio}
                      </Link>
                    </td>
                    <td className="px-3 py-2">
                      <div className="font-medium">{item.customer_name}</div>
                      {item.title && item.title !== item.project_name ? (
                        <div className="text-xs text-slate-500">{item.title}</div>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 text-xs">{item.project_name ?? "—"}</td>
                    <td className="px-3 py-2">{item.line_count}</td>
                    <td className="px-3 py-2">
                      {item.estimated_total_mxn !== null ? formatMxn(item.estimated_total_mxn) : "—"}
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-600">
                      {item.copper_age_hours === null
                        ? "Sin cobre"
                        : copperTtlLabel(item.copper_age_hours, item.copper_ttl_hours)}
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-500">{slaLabel(item.rfq.received_at)}</td>
                    <td className="px-3 py-2 text-xs">
                      <span className="traffic-red rounded px-1">{item.traffic.red}</span>{" "}
                      <span className="traffic-yellow rounded px-1">{item.traffic.yellow}</span>{" "}
                      <span className="traffic-green rounded px-1">{item.traffic.green}</span>
                      {item.traffic.por_cotizar > 0 ? (
                        <span className="ml-1 rounded bg-slate-200 px-1">PC {item.traffic.por_cotizar}</span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">{STATUS_LABEL[item.quote_status] ?? item.quote_status}</td>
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
