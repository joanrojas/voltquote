"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, newIdempotencyKey } from "@/lib/api-client";
import { partitionExceptionReview, requiresNomDisclaimer } from "@/lib/exception-review";
import { copperTtlLabel, formatConfidence, formatMxn, formatPct } from "@/lib/money";
import type { ApprovalGateResult, RfqWorkspaceResponse, WorkspaceQuoteLine } from "@/lib/types";
import { LostSaleCapture } from "@/components/LostSaleModal";

type Lane = "EXCEPTION" | "ALL" | "RED" | "YELLOW" | "GREEN" | "POR_COTIZAR";

export default function ReviewWorkspacePage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const rfqId = params.id;
  const [lane, setLane] = useState<Lane>("EXCEPTION");
  const [showGreens, setShowGreens] = useState(false);
  const [copied, setCopied] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [split, setSplit] = useState(42);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<"equivalents" | "catalog">("equivalents");
  const [catalogQ, setCatalogQ] = useState("");
  const [pin, setPin] = useState("");
  const [reason, setReason] = useState("COMPETITOR_MATCH");
  const [busyLine, setBusyLine] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [debouncedQ, setDebouncedQ] = useState("");
  const dragRef = useRef(false);

  const session = useQuery({
    queryKey: ["session"],
    queryFn: () => api<{ sandbox_mode: boolean }>("/api/session"),
  });

  const workspace = useQuery({
    queryKey: ["rfq", rfqId],
    queryFn: () => api<RfqWorkspaceResponse>(`/api/rfqs/${rfqId}`),
  });

  const data = workspace.data;
  const lines = data?.quote_lines ?? [];
  const partitioned = useMemo(() => partitionExceptionReview(lines), [lines]);
  const visible = useMemo(() => {
    const visibleLines = lines.filter((l) => l.status_override !== "DISCARDED");
    if (lane === "EXCEPTION") {
      return showGreens ? [...partitioned.exceptions, ...partitioned.greens] : partitioned.exceptions;
    }
    if (lane === "ALL") return visibleLines;
    if (lane === "POR_COTIZAR") return visibleLines.filter((l) => l.status_override === "POR_COTIZAR");
    return visibleLines.filter((l) => l.traffic_light === lane && l.status_override !== "POR_COTIZAR");
  }, [lane, lines, partitioned.exceptions, partitioned.greens, showGreens]);

  const active = lines.find((l) => l.id === activeId) ?? visible[0] ?? null;

  useEffect(() => {
    if (!activeId && visible[0]) setActiveId(visible[0].id);
  }, [activeId, visible]);

  const patch = useMutation({
    mutationFn: async (payload: Record<string, unknown> & { lineId: string }) => {
      if (!data) throw new Error("Workspace no cargado");
      setBusyLine(payload.lineId);
      const { lineId, ...body } = payload;
      return api<{
        quote_version: number;
        quote_totals: RfqWorkspaceResponse["totals"];
        updated_line: WorkspaceQuoteLine;
        approval_gates: ApprovalGateResult[];
      }>(`/api/rfqs/${rfqId}/lines/${lineId}`, {
        method: "PATCH",
        body: JSON.stringify({ expected_quote_version: data.quote.version, ...body }),
      });
    },
    onSuccess: async () => {
      setToast({ kind: "ok", text: "Línea actualizada" });
      await queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] });
      setBusyLine(null);
    },
    onError: async (error: Error & { status?: number; details?: { retry_after_seconds?: number } }) => {
      setBusyLine(null);
      const retryAfter = error.details?.retry_after_seconds;
      const lockout =
        error.status === 429 && retryAfter
          ? ` Demasiados intentos de PIN. Espera ${Math.max(1, Math.ceil(retryAfter / 60))} min e inténtalo de nuevo.`
          : "";
      setToast({
        kind: "error",
        text: `${error.message || "No se pudo actualizar la línea"}${lockout}`.trim(),
      });
      if (error.status === 409) await queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] });
    },
  });

  const bulkGreen = useMutation({
    mutationFn: async () => {
      if (!data) throw new Error("Workspace no cargado");
      return api<RfqWorkspaceResponse>(`/api/rfqs/${rfqId}/bulk-approve-green`, {
        method: "POST",
        body: JSON.stringify({ expected_quote_version: data.quote.version }),
      });
    },
    onSuccess: async () => {
      setToast({ kind: "ok", text: "Líneas verdes aprobadas" });
      await queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] });
    },
    onError: (error: Error) => setToast({ kind: "error", text: error.message }),
  });

  const approve = useMutation({
    mutationFn: async () => {
      if (!data) throw new Error("Workspace no cargado");
      return api<RfqWorkspaceResponse>(`/api/rfqs/${rfqId}/approve`, {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey() },
        body: JSON.stringify({ expected_quote_version: data.quote.version }),
      });
    },
    onSuccess: async () => {
      setToast({ kind: "ok", text: "Cotización aprobada" });
      await queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] });
      router.push(`/rfqs/${rfqId}/preview`);
    },
    onError: (error: Error) => setToast({ kind: "error", text: error.message }),
  });

  useEffect(() => {
    const handle = window.setTimeout(() => setDebouncedQ(catalogQ), 200);
    return () => window.clearTimeout(handle);
  }, [catalogQ]);

  const catalog = useQuery({
    queryKey: ["catalog", debouncedQ],
    queryFn: () =>
      api<{
        items: Array<{
          erp_sku_id: string;
          raw_description: string;
          erp_code: string;
          canonical_brand: string;
          list_price: number | null;
          currency?: "MXN" | "USD";
          qty_available_total: number;
        }>;
      }>(`/api/catalog/search?q=${encodeURIComponent(debouncedQ)}`),
    enabled: drawerOpen && drawerTab === "catalog",
    placeholderData: undefined,
  });
  const catalogItems = catalog.isFetching || catalogQ !== debouncedQ ? [] : (catalog.data?.items ?? []);

  const move = useCallback(
    (delta: number) => {
      if (!visible.length) return;
      const idx = Math.max(0, visible.findIndex((l) => l.id === active?.id));
      const next = visible[Math.min(visible.length - 1, Math.max(0, idx + delta))];
      if (next) setActiveId(next.id);
    },
    [active?.id, visible],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT") return;
      if (event.key === "j" || event.key === "ArrowDown") {
        event.preventDefault();
        move(1);
      } else if (event.key === "k" || event.key === "ArrowUp") {
        event.preventDefault();
        move(-1);
      } else if (event.key === "e") {
        setDrawerTab("equivalents");
        setDrawerOpen(true);
      } else if (event.key === "s") {
        setDrawerTab("catalog");
        setDrawerOpen(true);
      } else if (event.key === "Escape") {
        setDrawerOpen(false);
      } else if (event.key === "1") setLane("RED");
      else if (event.key === "2") setLane("YELLOW");
      else if (event.key === "3") setLane("GREEN");
      else if (event.key === "0") setLane("EXCEPTION");
      else if (event.key === "4") setLane("ALL");
      else if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        bulkGreen.mutate();
      } else if (event.key === "Enter" && active) {
        if (active.traffic_light === "RED") setDrawerOpen(true);
        else if (active.flags.includes("UOM_CONVERTED") && !active.uom_confirmed_by_user_id) {
          patch.mutate({ lineId: active.id, confirm_uom: true });
        } else if (requiresNomDisclaimer(active) && !active.equivalent_confirmed_by_user_id) {
          patch.mutate({ lineId: active.id, confirm_equivalent_nom_disclaimer: true });
        } else if (active.flags.includes("STALE_COPPER") && !active.copper_price_confirmed_at) {
          patch.mutate({ lineId: active.id, confirm_stale_copper: true });
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, bulkGreen, move, patch]);

  if (workspace.isLoading) {
    return <main className="p-6 text-slate-600">Cargando workspace…</main>;
  }
  if (workspace.error || !data) {
    return (
      <main className="p-6 text-rose-700">
        {(workspace.error as Error | undefined)?.message ?? "RFQ no encontrada"}
      </main>
    );
  }

  const blocked = data.approval_gates.filter((g) => g.blocked);
  const canApprove = blocked.length === 0 && data.quote.status === "DRAFT" && !patch.isPending;

  return (
    <main className="flex h-[calc(100vh-64px)] flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 bg-white px-4 py-2 text-sm">
        <Link href="/" className="text-copper-600 underline">
          Bandeja
        </Link>
        <span className="font-mono">{data.quote.folio}</span>
        <span>{data.customer?.legal_name}</span>
        {data.project_name ? (
          <span className="rounded bg-slate-100 px-2 py-0.5">Obra: {data.project_name}</span>
        ) : null}
        <span className="rounded bg-slate-100 px-2 py-0.5">{data.customer?.segment}</span>
        <span className="rounded bg-slate-100 px-2 py-0.5">
          {data.quote.currency} · TC USD ${data.totals.fx_rate_applied}
        </span>
        <span>
          🔴 {data.quote_lines.filter((l) => l.traffic_light === "RED" && l.status_override === "ACTIVE").length} 🟡{" "}
          {data.quote_lines.filter((l) => l.traffic_light === "YELLOW" && l.status_override === "ACTIVE").length} 🟢{" "}
          {data.quote_lines.filter((l) => l.traffic_light === "GREEN" && l.status_override === "ACTIVE").length}
        </span>
        <span className="ml-auto font-medium">
          {formatMxn(data.totals.subtotal)} + IVA {formatMxn(data.totals.iva_amount)} ={" "}
          {formatMxn(data.totals.grand_total)}
        </span>
        <span>Margen {formatPct(data.totals.overall_margin_pct)}</span>
        <button
          className="rounded bg-emerald-700 px-3 py-1 text-white disabled:opacity-40"
          onClick={() => bulkGreen.mutate()}
          disabled={
            bulkGreen.isPending ||
            data.quote.status !== "DRAFT" ||
            data.quote_lines.every(
              (l) => l.traffic_light !== "GREEN" || l.status_override !== "ACTIVE" || Boolean(l.green_confirmed_by_user_id),
            )
          }
        >
          {bulkGreen.isPending ? "Aprobando verdes…" : "Aprobar Verdes (Cmd+Enter)"}
        </button>
        <button
          className="rounded bg-ink-950 px-3 py-1 text-white disabled:opacity-40"
          disabled={!canApprove || approve.isPending}
          title={blocked.map((g) => g.message).join(" · ")}
          onClick={() => approve.mutate()}
        >
          {approve.isPending ? "Aprobando…" : "Aprobar y Generar Cotización"}
        </button>
        <Link className="text-sm underline" href={`/rfqs/${rfqId}/preview`}>
          Vista previa
        </Link>
        <button
          className="rounded bg-emerald-700 px-3 py-1 text-white disabled:opacity-40"
          disabled={!data.whatsapp_summary}
          onClick={async () => {
            if (!data.whatsapp_summary) {
              setToast({ kind: "error", text: "No hay resumen de WhatsApp para copiar" });
              return;
            }
            try {
              await navigator.clipboard.writeText(data.whatsapp_summary);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 2500);
              setToast({ kind: "ok", text: "Resumen copiado. Pégalo en WhatsApp; no se envía automáticamente." });
            } catch {
              setToast({ kind: "error", text: "No se pudo copiar el resumen. Copia el texto manualmente." });
            }
          }}
        >
          {copied ? "Copiado" : "Copiar para WhatsApp"}
        </button>
      </div>

      {blocked.length > 0 ? (
        <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-950">
          Bloqueos: {blocked.map((g) => g.message).join(" · ")}
        </div>
      ) : null}
      {data.quote.status === "APPROVED" ||
      data.quote.status === "SENT" ||
      data.quote.status === "WON" ||
      data.quote.status === "LOST" ? (
        <div className="border-b border-slate-200 bg-white px-4 py-2">
          <LostSaleCapture
            rfqId={rfqId}
            workspace={data}
            onChanged={() => queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] })}
          />
        </div>
      ) : null}
      {toast ? (
        <div
          role={toast.kind === "error" ? "alert" : "status"}
          className={`border-b px-4 py-2 text-xs ${
            toast.kind === "error" ? "border-rose-200 bg-rose-50 text-rose-800" : "border-emerald-200 bg-emerald-50 text-emerald-900"
          }`}
        >
          {toast.text}
        </div>
      ) : null}
      {approve.error ? (
        <div className="border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-800">
          {(approve.error as Error).message}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <section className="min-w-[240px] overflow-auto border-r border-slate-200 bg-white" style={{ width: `${split}%` }}>
          <div className="border-b border-slate-100 px-3 py-2 text-xs uppercase tracking-wide text-slate-500">
            Fuente original · {data.source_preview.kind}
          </div>
          <SourcePane preview={data.source_preview} active={active} onSelectLine={(lineNumber) => {
            const hit = lines.find((l) => l.line_number === lineNumber);
            if (hit) setActiveId(hit.id);
          }} />
        </section>
        <div
          className="w-1 cursor-col-resize bg-slate-300"
          onMouseDown={() => {
            dragRef.current = true;
            const onMove = (e: MouseEvent) => {
              if (!dragRef.current) return;
              const pct = (e.clientX / window.innerWidth) * 100;
              setSplit(Math.min(70, Math.max(25, pct)));
            };
            const onUp = () => {
              dragRef.current = false;
              window.removeEventListener("mousemove", onMove);
              window.removeEventListener("mouseup", onUp);
            };
            window.addEventListener("mousemove", onMove);
            window.addEventListener("mouseup", onUp);
          }}
        />
        <section className="min-w-0 flex-1 overflow-auto bg-slate-50">
          <div className="flex gap-2 border-b border-slate-200 bg-white px-3 py-2 text-xs">
            {(
              [
                ["EXCEPTION", `Excepciones (${partitioned.exceptions.length})`],
                ["ALL", `Todas (${lines.filter((l) => l.status_override !== "DISCARDED").length})`],
                ["RED", `Rojas (${lines.filter((l) => l.traffic_light === "RED" && l.status_override === "ACTIVE").length})`],
                ["YELLOW", `Amarillas (${lines.filter((l) => l.traffic_light === "YELLOW" && l.status_override === "ACTIVE").length})`],
                ["GREEN", `Verdes (${lines.filter((l) => l.traffic_light === "GREEN" && l.status_override === "ACTIVE").length})`],
                ["POR_COTIZAR", `Por Cotizar (${lines.filter((l) => l.status_override === "POR_COTIZAR").length})`],
              ] as Array<[Lane, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                className={`rounded px-2 py-1 ${lane === key ? "bg-ink-950 text-white" : "bg-slate-100"}`}
                onClick={() => setLane(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <table className="min-w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-100 text-[11px] uppercase text-slate-500">
              <tr>
                <th className="px-2 py-2">#</th>
                <th className="px-2 py-2">Solicitado</th>
                <th className="px-2 py-2">SKU / Marca</th>
                <th className="px-2 py-2">Cant. / UoM</th>
                <th className="px-2 py-2">Stock</th>
                <th className="px-2 py-2">Precio / Total</th>
                <th className="px-2 py-2">Margen</th>
              </tr>
            </thead>
            <tbody>
              {lane === "EXCEPTION" && partitioned.exceptions.length === 0 ? (
                <tr>
                  <td className="px-3 py-4 text-slate-600" colSpan={7}>
                    No hay excepciones. Las líneas verdes están listas.
                  </td>
                </tr>
              ) : null}
              {visible.map((line) => (
                <tr
                  key={line.id}
                  className={`cursor-pointer border-t border-slate-200 ${
                    active?.id === line.id ? "bg-amber-50" : "bg-white"
                  }`}
                  onClick={() => setActiveId(line.id)}
                >
                  <td className="px-2 py-2 align-top">
                    <div className="flex items-center gap-1">
                      <span
                        className={`inline-block h-2.5 w-2.5 rounded-full ${
                          line.traffic_light === "GREEN"
                            ? "bg-emerald-500"
                            : line.traffic_light === "YELLOW"
                              ? "bg-amber-400"
                              : "bg-rose-500"
                        }`}
                      />
                      {line.line_number}
                    </div>
                    <div className="text-[10px] text-slate-500">{formatConfidence(line.match_confidence)}</div>
                  </td>
                  <td className="max-w-[220px] px-2 py-2 align-top">
                    <div>{line.raw_text}</div>
                    <div className="text-slate-500">
                      {line.requested_qty} {line.requested_uom}
                    </div>
                  </td>
                  <td className="px-2 py-2 align-top">
                    <button
                      className="text-left font-medium text-copper-700 underline"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveId(line.id);
                        setDrawerOpen(true);
                      }}
                    >
                      {line.sku ? `${line.sku.erp_code} · ${line.sku.canonical_brand}` : "Sin match"}
                    </button>
                    <div className="text-slate-500">{line.sku?.raw_description}</div>
                    {requiresNomDisclaimer(line) ? (
                      <div className="mt-1 rounded bg-amber-100 px-1 py-0.5 text-[10px] text-amber-950">
                        {line.match_type === "MANUAL" ? "Cambio de marca" : "Equivalente"} — no garantiza NOM-001-SEDE /
                        UVIE
                        {line.equivalence_type === "FUNCTIONAL_CHECK_MOUNT"
                          ? " · Verificar montaje físico / busbar"
                          : ""}
                        {!line.equivalent_confirmed_by_user_id ? (
                          <button
                            className="ml-1 underline"
                            onClick={(e) => {
                              e.stopPropagation();
                              patch.mutate({ lineId: line.id, confirm_equivalent_nom_disclaimer: true });
                            }}
                          >
                            Confirmar aviso NOM
                          </button>
                        ) : (
                          <span className="ml-1 text-emerald-700">Aviso NOM confirmado</span>
                        )}
                      </div>
                    ) : null}
                    {line.mount_warning ? (
                      <div className="mt-1 rounded bg-rose-100 px-1 py-0.5 text-[10px] font-medium text-rose-800">
                        {line.mount_warning}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-2 py-2 align-top">
                    {line.status_override === "POR_COTIZAR" ? (
                      <div>—</div>
                    ) : (
                    <div className="flex flex-col gap-1" onClick={(e) => e.stopPropagation()}>
                      <input
                        className="w-16 rounded border px-1"
                        type="number"
                        min={0.01}
                        step="any"
                        defaultValue={line.requested_qty}
                        disabled={data.quote.status !== "DRAFT"}
                        onBlur={(e) => {
                          const next = Number(e.target.value);
                          if (Number.isFinite(next) && next > 0 && next !== line.requested_qty) {
                            patch.mutate({ lineId: line.id, requested_qty: next });
                          }
                        }}
                      />
                      <select
                        className="rounded border px-1"
                        value={line.requested_uom}
                        disabled={data.quote.status !== "DRAFT"}
                        onChange={(e) => patch.mutate({ lineId: line.id, requested_uom: e.target.value })}
                      >
                        {(line.allowed_uoms?.length ? line.allowed_uoms : [line.requested_uom, line.quoted_uom]).map((uom) => (
                          <option key={uom} value={uom}>
                            {uom}
                          </option>
                        ))}
                      </select>
                      <div className="text-[10px] text-slate-500">
                        Cotizado: {line.quoted_qty} {line.quoted_uom}
                      </div>
                    </div>
                    )}
                    {line.flags.includes("UOM_CONVERTED") ? (
                      <div className="mt-1 rounded bg-sky-50 px-1 py-0.5 text-[10px] text-sky-900">
                        {line.conversion_formula}
                        {!line.uom_confirmed_by_user_id ? (
                          <button
                            className="ml-1 underline"
                            onClick={(e) => {
                              e.stopPropagation();
                              patch.mutate({ lineId: line.id, confirm_uom: true });
                            }}
                          >
                            Confirmar UoM
                          </button>
                        ) : (
                          <span className="ml-1 text-emerald-700">UoM confirmada</span>
                        )}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-2 py-2 align-top">
                    {line.stock_by_branch
                      .map((b) => `${b.branch_code.replace("SUC_", "").replace("CEDIS_", "")}: ${b.qty_available}`)
                      .join(" | ") || "—"}
                    {line.flags.includes("ZERO_STOCK") || line.qty_available_total <= 0 ? (
                      <div className="mt-1 rounded bg-rose-100 px-1 py-0.5 text-[10px] font-medium text-rose-800">
                        Sin existencia — confirmar tiempo de entrega
                      </div>
                    ) : line.qty_available_total < line.quoted_qty ? (
                      <div className="mt-1 rounded bg-amber-100 px-1 py-0.5 text-[10px] text-amber-950">
                        Stock insuficiente: pedido {line.quoted_qty} / disponible {line.qty_available_total}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-2 py-2 align-top">
                    {busyLine === line.id ? (
                      <div className="h-8 animate-pulse rounded bg-slate-200" />
                    ) : line.status_override === "POR_COTIZAR" ? (
                      <div>—</div>
                    ) : (
                      <>
                        <div>
                          {formatMxn(line.unit_net_price)} · Desc.{" "}
                          <input
                            className="w-12 rounded border px-1"
                            type="number"
                            min={0}
                            max={line.discount_ceiling_pct}
                            step="0.1"
                            defaultValue={line.discount_pct}
                            disabled={data.quote.status !== "DRAFT"}
                            onClick={(e) => e.stopPropagation()}
                            onBlur={(e) => {
                              const next = Number(e.target.value);
                              if (Number.isFinite(next) && next !== line.discount_pct) {
                                patch.mutate({ lineId: line.id, discount_pct: next });
                              }
                            }}
                          />
                          %
                        </div>
                        <div className="text-[10px] text-slate-500">Tope {line.discount_ceiling_pct}%</div>
                        <div className="font-medium">{formatMxn(line.line_total)}</div>
                        {line.is_copper_indexed ? (
                          <div
                            className={`mt-1 rounded px-1 py-0.5 text-[10px] ${
                              line.flags.includes("STALE_COPPER") ? "bg-amber-100" : "bg-emerald-50"
                            }`}
                          >
                            {copperTtlLabel(line.copper_age_hours, data.distributor.copper_ttl_hours)}
                            {line.flags.includes("STALE_COPPER") && !line.copper_price_confirmed_at ? (
                              <button
                                className="ml-1 underline"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  patch.mutate({ lineId: line.id, confirm_stale_copper: true });
                                }}
                              >
                                Confirmar precio vigente
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </>
                    )}
                  </td>
                  <td className="px-2 py-2 align-top">
                    <div className={line.flags.includes("BELOW_MARGIN_FLOOR") ? "text-rose-700" : "text-emerald-700"}>
                      {formatPct(line.line_margin_pct)}
                    </div>
                    {line.flags.includes("BELOW_MARGIN_FLOOR") ? (
                      <div className="mt-1 text-[10px]">
                        Bajo piso mínimo ({line.min_margin_pct}%)
                        {line.margin_approved_by_user_id ? (
                          <span className="ml-1 text-emerald-700">Override autorizado</span>
                        ) : (
                          <div className="mt-1 space-y-1">
                            <select
                              className="w-full rounded border px-1"
                              value={reason}
                              onChange={(e) => setReason(e.target.value)}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <option value="COMPETITOR_MATCH">Igualar competencia</option>
                              <option value="STRATEGIC_ACCOUNT">Cuenta estratégica</option>
                              <option value="VOLUME_BUNDLE">Paquete por volumen</option>
                              <option value="CLEARANCE">Salida de inventario</option>
                            </select>
                            <input
                              className="w-full rounded border px-1"
                              placeholder="PIN supervisor"
                              type="password"
                              autoComplete="off"
                              value={pin}
                              onChange={(e) => setPin(e.target.value)}
                              onClick={(e) => e.stopPropagation()}
                            />
                            {session.data?.sandbox_mode ? (
                              <div className="text-[10px] text-slate-500">
                                Entorno sandbox: usa el PIN de supervisor configurado
                              </div>
                            ) : null}
                            <button
                              className="underline"
                              onClick={(e) => {
                                e.stopPropagation();
                                patch.mutate({
                                  lineId: line.id,
                                  margin_override: { reason_code: reason, supervisor_pin: pin },
                                });
                              }}
                            >
                              Autorizar margen
                            </button>
                          </div>
                        )}
                      </div>
                    ) : null}
                    {line.traffic_light === "RED" && line.status_override !== "POR_COTIZAR" ? (
                      <button
                        className="mt-1 block underline"
                        onClick={(e) => {
                          e.stopPropagation();
                          patch.mutate({ lineId: line.id, status_override: "POR_COTIZAR" });
                        }}
                      >
                        Marcar Por Cotizar
                      </button>
                    ) : null}
                    {line.status_override === "POR_COTIZAR" ? (
                      <button
                        className="mt-1 block underline"
                        onClick={(e) => {
                          e.stopPropagation();
                          patch.mutate({ lineId: line.id, status_override: "ACTIVE" });
                        }}
                      >
                        Restaurar línea
                      </button>
                    ) : null}
                    <button
                      className="mt-1 block underline text-slate-600"
                      onClick={(e) => {
                        e.stopPropagation();
                        patch.mutate({ lineId: line.id, discard_line: true });
                      }}
                    >
                      Descartar línea
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {lane === "EXCEPTION" && partitioned.greens.length > 0 ? (
            <div className="border-t border-slate-200 bg-white px-3 py-2">
              <button
                className="text-sm text-copper-700 underline"
                aria-expanded={showGreens}
                onClick={() => setShowGreens((open) => !open)}
              >
                {showGreens
                  ? "Ocultar líneas verdes listas"
                  : partitioned.greens.length === 1
                    ? "Ver 1 línea verde lista"
                    : `Ver ${partitioned.greens.length} líneas verdes listas`}
              </button>
            </div>
          ) : null}
        </section>
      </div>

      {drawerOpen && active ? (
        <aside className="absolute right-0 top-[64px] z-20 h-[calc(100vh-64px)] w-[420px] overflow-auto border-l border-slate-200 bg-white p-4 shadow-xl">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">Equivalentes y Stock</h3>
            <button onClick={() => setDrawerOpen(false)}>Cerrar</button>
          </div>
          <p className="mt-2 rounded bg-amber-50 p-2 text-xs text-amber-950">
            Equivalente — no garantiza NOM-001-SEDE / UVIE ni compatibilidad física de montaje.
          </p>
          <div className="mt-3 flex gap-2 text-sm">
            <button className={drawerTab === "equivalents" ? "font-semibold" : ""} onClick={() => setDrawerTab("equivalents")}>
              Top-3
            </button>
            <button className={drawerTab === "catalog" ? "font-semibold" : ""} onClick={() => setDrawerTab("catalog")}>
              Buscar en Catálogo
            </button>
          </div>
          {drawerTab === "equivalents" ? (
            <ul className="mt-3 space-y-2 text-sm">
              {active.sku ? (
                <li className="rounded border border-emerald-200 bg-emerald-50 p-2">
                  Top-1: {active.sku.erp_code} · {active.sku.raw_description}
                </li>
              ) : null}
              {active.mount_warning ? (
                <li className="rounded border border-rose-200 bg-rose-50 p-2 text-xs font-medium text-rose-800">
                  {active.mount_warning}
                </li>
              ) : null}
              {active.candidate_alternatives.map((alt) => (
                <li key={alt.erp_sku_id} className="rounded border p-2">
                  <div className="font-medium">
                    {alt.erp_code ?? alt.erp_sku_id} · {alt.canonical_brand ?? ""}
                  </div>
                  <div className="text-xs text-slate-600">{alt.raw_description}</div>
                  <div className="text-xs text-slate-500">
                    {formatConfidence(alt.score)} · {alt.reason}
                  </div>
                  <div className="text-xs text-slate-700">
                    {alt.unit_net_price != null ? formatMxn(alt.unit_net_price) : "—"} · Stock{" "}
                    {alt.qty_available_total ?? "—"} · Margen{" "}
                    {alt.line_margin_pct != null ? formatPct(alt.line_margin_pct) : "—"}
                  </div>
                  <button
                    className="mt-1 text-copper-700 underline"
                    onClick={() =>
                      patch.mutate({
                        lineId: active.id,
                        matched_sku_id: alt.erp_sku_id,
                        match_type: alt.erp_sku_id === active.ai_original_sku_id ? "EXACT" : "EQUIVALENT",
                      })
                    }
                  >
                    Usar este SKU
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="mt-3">
              <input
                className="w-full rounded border px-2 py-1 text-sm"
                placeholder="Buscar SKU, MPN o descripción"
                value={catalogQ}
                onChange={(e) => setCatalogQ(e.target.value)}
              />
              {catalog.isFetching || catalogQ !== debouncedQ ? (
                <p className="mt-2 text-sm text-slate-600">Buscando en el catálogo…</p>
              ) : catalog.error ? (
                <p className="mt-2 text-sm text-rose-700" role="alert">
                  {(catalog.error as Error).message || "No se pudo buscar el catálogo. Reintenta."}
                </p>
              ) : catalogItems.length === 0 ? (
                <p className="mt-2 text-sm text-slate-600">
                  No hay SKUs para “{catalogQ.trim() || "esta búsqueda"}”. Prueba código, MPN o descripción.
                </p>
              ) : (
                <ul className="mt-2 space-y-2 text-sm">
                  {catalogItems.map((item) => (
                    <li key={item.erp_sku_id} className="rounded border p-2">
                      <div className="font-medium">
                        {item.erp_code} · {item.raw_description} · {item.canonical_brand}
                      </div>
                      <div className="text-xs text-slate-500">
                        {item.list_price != null ? formatMxn(item.list_price, item.currency ?? "MXN") : "—"} · Stock{" "}
                        {item.qty_available_total}
                      </div>
                      <button
                        className="mt-1 text-copper-700 underline"
                        disabled={patch.isPending}
                        onClick={() =>
                          patch.mutate({
                            lineId: active.id,
                            matched_sku_id: item.erp_sku_id,
                            match_type: "MANUAL",
                          })
                        }
                      >
                        Seleccionar
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {requiresNomDisclaimer(active) ? (
            <button
              className="mt-4 w-full rounded bg-amber-600 px-3 py-2 text-sm text-white"
              onClick={() => patch.mutate({ lineId: active.id, confirm_equivalent_nom_disclaimer: true })}
            >
              Confirmar equivalente y aviso NOM-001-SEDE
            </button>
          ) : null}
          <button
            className="mt-2 w-full rounded border px-3 py-2 text-sm"
            onClick={() => patch.mutate({ lineId: active.id, status_override: "POR_COTIZAR" })}
          >
            Marcar como Por Cotizar / Pendiente
          </button>
          {active.status_override === "POR_COTIZAR" ? (
            <button
              className="mt-2 w-full rounded border px-3 py-2 text-sm"
              onClick={() => patch.mutate({ lineId: active.id, status_override: "ACTIVE" })}
            >
              Restaurar línea
            </button>
          ) : null}
          <button
            className="mt-2 w-full rounded border px-3 py-2 text-sm"
            onClick={() => patch.mutate({ lineId: active.id, discard_line: true })}
          >
            Descartar línea
          </button>
        </aside>
      ) : null}
    </main>
  );
}

function SourcePane({
  preview,
  active,
  onSelectLine,
}: {
  preview: RfqWorkspaceResponse["source_preview"];
  active: WorkspaceQuoteLine | null;
  onSelectLine: (lineNumber: number) => void;
}) {
  if (preview.kind === "EXCEL" || preview.kind === "CSV") {
    return (
      <table className="min-w-full text-xs">
        <thead>
          <tr className="bg-slate-50">
            {(preview.headers ?? []).map((h) => (
              <th key={h} className="px-2 py-1 text-left">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(preview.rows ?? []).map((row, idx) => {
            const lineNumber = idx + 1;
            const highlighted = active?.line_number === lineNumber;
            return (
              <tr
                key={row.row}
                className={highlighted ? "bg-amber-200" : "hover:bg-slate-50"}
                onClick={() => onSelectLine(lineNumber)}
              >
                {row.cells.map((cell, i) => (
                  <td key={i} className="px-2 py-1">
                    {cell}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    );
  }

  const text = preview.text ?? "";
  const lines = text.split(/\n/);
  return (
    <pre className="whitespace-pre-wrap p-3 font-sans text-sm">
      {lines.map((line, idx) => {
        const highlighted = active?.raw_text && line.includes(active.raw_text);
        return (
          <div key={idx} className={highlighted ? "bg-amber-200" : ""}>
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}
