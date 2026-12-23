"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { ExamplePicker, type DemoExample } from "@/components/demo/example-picker";
import { FollowUpList } from "@/components/inbox/follow-up-list";
import { IntakePanel, type IntakeCreatePayload } from "@/components/inbox/intake-panel";
import { ActionButton } from "@/components/ui/action-button";
import { AlertBanner, EmptyState } from "@/components/ui/feedback";
import { MoneyCell } from "@/components/ui/money-cell";
import { TableSkeleton } from "@/components/ui/skeleton";
import { StatusBadge, quoteStatusTone } from "@/components/ui/status-badge";
import { api, newIdempotencyKey } from "@/lib/api-client";
import { inboxItemHasExceptions } from "@/lib/exception-review";
import { formatElapsed } from "@/lib/follow-up";
import {
  INBOX_POLL_MS,
  arrivalNotice,
  inboxRefreshError,
  newInboxArrivals,
} from "@/lib/inbox-live";
import { copperTtlLabel } from "@/lib/money";
import { requestTitle } from "@/lib/plain-copy";
import type { CustomerView, RfqListItem, RfqWorkspaceResponse } from "@/lib/types";
import { preparePhotoForUpload } from "@/lib/image-downscale";
import {
  CLIENT_UPLOAD_GUARD_BYTES,
  isSupportedRfqUploadName,
  MAX_UPLOAD_BYTES,
  UNSUPPORTED_RFQ_UPLOAD_MESSAGE,
} from "@/lib/upload-limits";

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

/** The demo examples are priced for this seeded buyer. */
const EXAMPLE_CUSTOMER_ID = "cust-CLI-0482";

export const INBOX_SLA_MINUTES = 3;
export const FIRST_RESPONSE_GOAL = `Meta de primera respuesta: ${INBOX_SLA_MINUTES} minutos`;

export function slaSnapshot(receivedAt: string, now = Date.now()) {
  const elapsedMs = Math.max(0, now - new Date(receivedAt).getTime());
  const elapsedMin = elapsedMs / 60000;
  const remaining = INBOX_SLA_MINUTES - elapsedMin;
  if (remaining > 1) {
    return { tone: "sla-ok" as const, label: `Responder en ${Math.ceil(remaining)} min`, breached: false, elapsedMin };
  }
  if (remaining > 0) {
    return { tone: "sla-warn" as const, label: "Responder en menos de 1 min", breached: false, elapsedMin };
  }
  return {
    tone: "sla-breach" as const,
    label: `Respuesta atrasada ${formatElapsed(-remaining * 60_000)}`,
    breached: true,
    elapsedMin,
  };
}

/** Only a draft still owes the buyer a first response. Other statuses have no live SLA. */
export function quoteSla(status: RfqListItem["quote_status"], receivedAt: string, now = Date.now()) {
  return status === "DRAFT" ? slaSnapshot(receivedAt, now) : null;
}

function exceptionScore(item: RfqListItem): number {
  return item.traffic.red * 100 + item.traffic.yellow * 10 + item.traffic.por_cotizar;
}

export function prioritizeInbox(items: RfqListItem[], now = Date.now()): RfqListItem[] {
  return [...items].sort((a, b) => {
    const breachedA = quoteSla(a.quote_status, a.rfq.received_at, now)?.breached ?? false;
    const breachedB = quoteSla(b.quote_status, b.rfq.received_at, now)?.breached ?? false;
    if (breachedA !== breachedB) return breachedA ? -1 : 1;
    const scoreDiff = exceptionScore(b) - exceptionScore(a);
    if (scoreDiff !== 0) return scoreDiff;
    return new Date(a.rfq.received_at).getTime() - new Date(b.rfq.received_at).getTime();
  });
}

export function QuoteQueue({ demoMode }: { demoMode: boolean }) {
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const [arrivalToast, setArrivalToast] = useState<{ tone: "notice" | "error"; text: string } | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [tabVisible, setTabVisible] = useState(true);
  const [statusFilter, setStatusFilter] = useState("");
  const [inboxView, setInboxView] = useState<"exceptions" | "all" | "follow-up">("exceptions");
  const [buyerFilter, setBuyerFilter] = useState("");
  const [obraQuery, setObraQuery] = useState("");
  const knownIds = useRef<Set<string> | null>(null);
  const toastedRefreshError = useRef<string | null>(null);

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
    refetchInterval: tabVisible ? INBOX_POLL_MS : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  });
  const goldens = useQuery({
    queryKey: ["golden"],
    queryFn: () => api<{ items: GoldenItem[] }>("/api/sandbox/golden"),
    enabled: demoMode,
  });

  const create = useMutation({
    mutationFn: async (payload: IntakeCreatePayload) => {
      if (payload.files?.length) {
        // With at least one readable source the server creates the quote and names the rest.
        if (!payload.pasted_text && !payload.files.some((file) => isSupportedRfqUploadName(file.name))) {
          throw new Error(UNSUPPORTED_RFQ_UPLOAD_MESSAGE);
        }
        const tooLarge = payload.files.find((file) => file.size > MAX_UPLOAD_BYTES);
        if (tooLarge) {
          throw new Error(`El archivo ${tooLarge.name} supera 5 MB. Toma la foto con menor resolución o pega el texto.`);
        }
        const files = await Promise.all(payload.files.map(preparePhotoForUpload));
        const oversized = files.find((file) => file.size > CLIENT_UPLOAD_GUARD_BYTES);
        if (oversized) {
          throw new Error(
            `El archivo ${oversized.name} supera 4 MB. Reduce el archivo o pega el texto.`,
          );
        }
        if (files.reduce((total, file) => total + file.size, 0) > CLIENT_UPLOAD_GUARD_BYTES) {
          throw new Error("Los archivos juntos superan 4 MB. Divídelos en varias cotizaciones.");
        }
        const form = new FormData();
        files.forEach((file) => form.append("files", file));
        if (payload.pasted_text) form.append("pasted_text", payload.pasted_text);
        if (payload.customer_id) form.append("customer_id", payload.customer_id);
        if (payload.customer_unassigned) form.append("customer_unassigned", "true");
        if (payload.project_name) form.append("project_name", payload.project_name);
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
          golden_rfq_id: payload.golden_rfq_id,
          pasted_text: payload.pasted_text,
          customer_id: payload.customer_id,
          customer_unassigned: payload.customer_unassigned,
          project_name: payload.project_name,
        }),
      });
    },
    onSuccess: async (workspace) => {
      setNotice(`Cotización ${workspace.quote.folio} creada`);
      await queryClient.invalidateQueries({ queryKey: ["rfqs"] });
      window.location.href = `/rfqs/${workspace.rfq.id}`;
    },
    onError: (error: Error) => {
      setNotice(error.message || "No se pudo crear la cotización");
    },
  });

  useEffect(() => {
    const syncVisibility = () => setTabVisible(document.visibilityState === "visible");
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => document.removeEventListener("visibilitychange", syncVisibility);
  }, []);

  useEffect(() => {
    if (!tabVisible) return;
    void inbox.refetch();
  }, [tabVisible]);

  useEffect(() => {
    knownIds.current = null;
  }, [inboxParams]);

  useEffect(() => {
    if (!inbox.data) return;
    const arrivals = newInboxArrivals(knownIds.current, inbox.data.items);
    knownIds.current = new Set(inbox.data.items.map((item) => item.rfq.id));
    const noticeText = arrivalNotice(arrivals);
    if (noticeText) setArrivalToast({ tone: "notice", text: noticeText });
    setRefreshError(null);
    toastedRefreshError.current = null;
  }, [inbox.data, inbox.dataUpdatedAt]);

  useEffect(() => {
    if (!inbox.error) return;
    const message = inboxRefreshError(inbox.error);
    setRefreshError(message);
    if (toastedRefreshError.current !== message) {
      toastedRefreshError.current = message;
      setArrivalToast({ tone: "error", text: message });
    }
  }, [inbox.error, inbox.errorUpdatedAt]);

  const items = inbox.data?.items ?? [];
  const visibleItems = useMemo(() => {
    const filtered =
      inboxView === "exceptions"
        ? items.filter(
            (item) => inboxItemHasExceptions(item.traffic) || (!item.customer_id && item.quote_status === "DRAFT"),
          )
        : items;
    return prioritizeInbox(filtered);
  }, [inboxView, items]);
  const counts = useMemo(
    () => ({
      total: visibleItems.length,
      review: visibleItems.filter((i) => i.quote_status === "DRAFT").length,
      hidden: items.length - visibleItems.length,
    }),
    [items.length, visibleItems],
  );

  function loadExample(example: DemoExample) {
    create.mutate({
      pasted_text: example.pastedText,
      customer_id: EXAMPLE_CUSTOMER_ID,
      project_name: example.projectName,
    });
  }

  return (
    <main className="mx-auto grid w-full max-w-[1600px] gap-4 overflow-x-hidden px-4 py-5 lg:grid-cols-[320px_minmax(0,1fr)]">
      <IntakePanel
        customers={customers.data?.items ?? []}
        customersError={customers.error ? (customers.error as Error).message : null}
        creating={create.isPending}
        createError={create.error ? (create.error as Error).message : null}
        notice={notice}
        demoExamples={demoMode ? (goldens.data?.items ?? []) : null}
        onCreate={(payload) => create.mutate(payload)}
        onNotice={setNotice}
      />

      <section
        className="min-w-0 rounded-xl border border-slate-200 bg-white shadow-panel"
        data-testid="quote-queue"
        data-live-poll-ms={INBOX_POLL_MS}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
          <div>
            <h2 className="text-lg font-semibold">Bandeja de solicitudes</h2>
            <p className="text-sm text-slate-500">
              {inboxView === "follow-up"
                ? "Cotizaciones por dar seguimiento hoy"
                : `${counts.total} ${counts.total === 1 ? "solicitud" : "solicitudes"} · ${counts.review} en borrador`}
              {inboxView === "exceptions" ? " · solo excepciones (Rojo, Amarillo, Por Cotizar, Sin cliente)" : ""}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {demoMode ? (
              <ExamplePicker disabled={create.isPending} busy={create.isPending} onPick={loadExample} />
            ) : null}
            <Link href="/clientes" className="text-sm text-copper-700 underline">
              Directorio de compradores
            </Link>
          </div>
        </div>
        <div className="flex flex-wrap gap-2 border-b border-slate-100 px-4 py-3 text-xs">
          <ActionButton
            variant={inboxView === "exceptions" ? "selected" : "secondary"}
            className="px-2 py-1 text-xs"
            onClick={() => setInboxView("exceptions")}
          >
            Excepciones
          </ActionButton>
          <ActionButton
            variant={inboxView === "all" ? "selected" : "secondary"}
            className="px-2 py-1 text-xs"
            onClick={() => setInboxView("all")}
          >
            Todos
          </ActionButton>
          <ActionButton
            variant={inboxView === "follow-up" ? "selected" : "secondary"}
            className="px-2 py-1 text-xs"
            onClick={() => setInboxView("follow-up")}
          >
            Por dar seguimiento
          </ActionButton>
          {(inboxView === "follow-up" ? [] : STATUS_FILTERS).map(([value, label]) => (
            <ActionButton
              key={label}
              variant={statusFilter === value ? "selected" : "secondary"}
              className="px-2 py-1 text-xs"
              onClick={() => setStatusFilter(value)}
            >
              {label}
            </ActionButton>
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
        {arrivalToast ? (
          <div className="px-4 py-3" data-testid="inbox-arrival-toast">
            <AlertBanner tone={arrivalToast.tone === "error" ? "error" : "notice"}>{arrivalToast.text}</AlertBanner>
          </div>
        ) : null}
        {refreshError || inbox.error ? (
          <div className="px-4 py-3" data-testid="inbox-refresh-error">
            <AlertBanner>{refreshError || inboxRefreshError(inbox.error)}</AlertBanner>
          </div>
        ) : null}
        {inboxView === "follow-up" ? <FollowUpList customerId={buyerFilter} project={obraQuery.trim()} /> : null}
        <div className="max-w-full overflow-x-auto" hidden={inboxView === "follow-up"}>
          {inbox.isLoading ? (
            <TableSkeleton rows={6} columns={6} />
          ) : (
            <table className="min-w-[760px] w-full text-left text-sm" data-testid="quote-queue-table">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2">Folio</th>
                  <th className="px-3 py-2">Comprador</th>
                  <th className="px-3 py-2">Obra</th>
                  <th className="px-3 py-2">Total MXN</th>
                  <th className="px-3 py-2">Semáforo</th>
                  <th className="px-3 py-2">Estado</th>
                </tr>
              </thead>
              <tbody>
                {visibleItems.length === 0 ? (
                  <tr>
                    <td className="px-3 py-6 text-slate-500" colSpan={6}>
                      <EmptyState
                        title={
                          inboxView === "exceptions"
                            ? "No hay solicitudes con excepciones."
                            : "No hay solicitudes con esos filtros."
                        }
                        detail={
                          inboxView === "exceptions"
                            ? "Cambia a Todos para ver las cotizaciones en verde, o ajusta estado, comprador u obra."
                            : "Cambia el estado, el comprador o la obra."
                        }
                      />
                    </td>
                  </tr>
                ) : (
                  visibleItems.map((item) => {
                    const sla = quoteSla(item.quote_status, item.rfq.received_at);
                    return (
                      <tr key={item.rfq.id} className="border-t border-slate-100 hover:bg-orange-50/40">
                        <td className="px-3 py-2">
                          <Link className="whitespace-nowrap font-mono text-xs text-copper-600 underline" href={`/rfqs/${item.rfq.id}`}>
                            {item.folio}
                          </Link>
                          <div className="mt-1 text-[11px] text-slate-500">{item.line_count} líneas</div>
                        </td>
                        <td className="px-3 py-2">
                          {item.customer_id ? (
                            <div className="font-medium">{item.customer_name}</div>
                          ) : (
                            <StatusBadge tone="sla-warn">Cliente sin asignar</StatusBadge>
                          )}
                          {item.title && item.title !== item.project_name ? (
                            <div className="text-xs text-slate-500">{requestTitle(item.title)}</div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2 text-xs">{item.project_name ? requestTitle(item.project_name) : "—"}</td>
                        <td className="px-3 py-2">
                          <MoneyCell amount={item.estimated_total_mxn} />
                          <div className="mt-1 text-[11px] text-slate-500">
                            {item.copper_age_hours === null
                              ? "Sin cobre"
                              : copperTtlLabel(item.copper_age_hours, item.copper_ttl_hours)}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-xs">
                          <div className="flex flex-wrap items-center gap-1">
                            <StatusBadge tone="red">{item.traffic.red}</StatusBadge>
                            <StatusBadge tone="yellow">{item.traffic.yellow}</StatusBadge>
                            <StatusBadge tone="green">{item.traffic.green}</StatusBadge>
                            {item.traffic.por_cotizar > 0 ? (
                              <StatusBadge tone="neutral">Por cotizar {item.traffic.por_cotizar}</StatusBadge>
                            ) : null}
                          </div>
                          {sla ? (
                            <div className="mt-1">
                              <StatusBadge tone={sla.tone} title={FIRST_RESPONSE_GOAL}>
                                {sla.label}
                              </StatusBadge>
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2">
                          <StatusBadge tone={quoteStatusTone(item.quote_status)}>
                            {STATUS_LABEL[item.quote_status] ?? item.quote_status}
                          </StatusBadge>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </main>
  );
}
