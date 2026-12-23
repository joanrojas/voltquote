"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BomReviewTable } from "@/components/rfq/bom-review-table";
import { CREDIT_ACK_ID, CreditHoldNotice } from "@/components/rfq/credit-hold-notice";
import { MatchDrawer, type CatalogHit } from "@/components/rfq/match-drawer";
import { nextStep, pendingGates } from "@/components/rfq/next-step";
import { SourcePane } from "@/components/rfq/source-pane";
import { TotalsPanel } from "@/components/rfq/totals-panel";
import { WorkbenchHeader } from "@/components/rfq/workbench-header";
import { ActionButton } from "@/components/ui/action-button";
import { AlertBanner } from "@/components/ui/feedback";
import { TableSkeleton } from "@/components/ui/skeleton";
import { api, newIdempotencyKey } from "@/lib/api-client";
import { partitionExceptionReview } from "@/lib/exception-review";
import { fetchQuotePdf, saveFile } from "@/lib/quote-pdf-client";
import { lineElementId, SOURCE_KIND_LABEL, workbenchEnterAction } from "@/components/rfq/workbench-utils";
import {
  originalMediaFile,
  originalSourceLabel,
  shouldOpenOriginalByDefault,
} from "@/lib/inbox-live";
import type { ApprovalGateResult, RfqWorkspaceResponse, WorkspaceQuoteLine } from "@/lib/types";

type Lane = "EXCEPTION" | "ALL" | "RED" | "YELLOW" | "GREEN" | "POR_COTIZAR" | "DISCARDED";

export function QuoteWorkbench() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const rfqId = params.id;
  const [lane, setLane] = useState<Lane>("EXCEPTION");
  const [showGreens, setShowGreens] = useState(false);
  const [copied, setCopied] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [sourceToggle, setSourceToggle] = useState<boolean | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<"equivalents" | "catalog">("equivalents");
  const [catalogQ, setCatalogQ] = useState("");
  const [pin, setPin] = useState("");
  const [reason, setReason] = useState("COMPETITOR_MATCH");
  const [busyLine, setBusyLine] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [debouncedQ, setDebouncedQ] = useState("");
  const [pdfBusy, setPdfBusy] = useState(false);
  const [creditAck, setCreditAck] = useState<string | null>(null);
  const [shownLine, setShownLine] = useState<{ id: string } | null>(null);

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
    const visibleLines = lines.filter((line) => line.status_override !== "DISCARDED");
    if (lane === "EXCEPTION") {
      return showGreens ? [...partitioned.exceptions, ...partitioned.greens] : partitioned.exceptions;
    }
    if (lane === "ALL") return visibleLines;
    if (lane === "DISCARDED") return lines.filter((line) => line.status_override === "DISCARDED");
    if (lane === "POR_COTIZAR") return visibleLines.filter((line) => line.status_override === "POR_COTIZAR");
    return visibleLines.filter((line) => line.traffic_light === lane && line.status_override !== "POR_COTIZAR");
  }, [lane, lines, partitioned.exceptions, partitioned.greens, showGreens]);

  const active = lines.find((line) => line.id === activeId) ?? visible[0] ?? null;

  useEffect(() => {
    if (!activeId && visible[0]) setActiveId(visible[0].id);
  }, [activeId, visible]);

  const patch = useMutation({
    mutationFn: async (payload: Record<string, unknown> & { lineId: string }) => {
      if (!data) throw new Error("La cotización aún no carga. Inténtalo de nuevo.");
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
    onSuccess: async (_result, payload) => {
      setToast({
        kind: "ok",
        text: payload.discard_line
          ? "Línea descartada. Puedes restaurarla en el filtro Descartadas."
          : "Línea actualizada",
      });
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
      if (!data) throw new Error("La cotización aún no carga. Inténtalo de nuevo.");
      return api<RfqWorkspaceResponse>(`/api/rfqs/${rfqId}/bulk-approve-green`, {
        method: "POST",
        body: JSON.stringify({ expected_quote_version: data.quote.version }),
      });
    },
    onSuccess: async () => {
      setToast({ kind: "ok", text: "Líneas verdes aprobadas" });
      await queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] });
    },
    onError: (error: Error) =>
      setToast({ kind: "error", text: error.message || "No se pudieron aprobar las líneas verdes. Reintenta." }),
  });

  // Runs after the filter that contains the line has rendered.
  useEffect(() => {
    if (shownLine) document.getElementById(lineElementId(shownLine.id))?.scrollIntoView({ block: "center" });
  }, [shownLine]);

  // The server drops the acknowledgement with every new revision, so the checkbox must follow.
  useEffect(() => setCreditAck(null), [data?.revision]);

  const approve = useMutation({
    mutationFn: async () => {
      if (!data) throw new Error("La cotización aún no carga. Inténtalo de nuevo.");
      return api<RfqWorkspaceResponse>(`/api/rfqs/${rfqId}/approve`, {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey() },
        body: JSON.stringify({
          expected_quote_version: data.quote.version,
          ...(creditAck ? { acknowledged_credit_status: creditAck } : {}),
        }),
      });
    },
    onSuccess: async () => {
      setToast({ kind: "ok", text: "Cotización aprobada" });
      await queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] });
      router.push(`/rfqs/${rfqId}/preview`);
    },
    onError: async (error: Error) => {
      setToast({ kind: "error", text: error.message || "No se pudo aprobar la cotización. Revisa lo que falta y reintenta." });
      await queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] });
    },
  });

  useEffect(() => {
    const handle = window.setTimeout(() => setDebouncedQ(catalogQ), 200);
    return () => window.clearTimeout(handle);
  }, [catalogQ]);

  const catalog = useQuery({
    queryKey: ["catalog", debouncedQ],
    queryFn: () => api<{ items: CatalogHit[] }>(`/api/catalog/search?q=${encodeURIComponent(debouncedQ)}`),
    enabled: drawerOpen && drawerTab === "catalog",
    placeholderData: undefined,
  });
  const catalogItems = catalog.isFetching || catalogQ !== debouncedQ ? [] : (catalog.data?.items ?? []);

  const move = useCallback(
    (delta: number) => {
      if (!visible.length) return;
      const idx = Math.max(0, visible.findIndex((line) => line.id === active?.id));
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
      }       else if (event.key === "Enter" && active) {
        const action = workbenchEnterAction({
          targetTag: target.tagName,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
          patchPending: patch.isPending,
          line: active,
        });
        if (action === "ignore") return;
        if (action === "open-drawer") setDrawerOpen(true);
        else if (action === "confirm-uom") {
          patch.mutate({ lineId: active.id, confirm_uom: true });
        } else if (action === "confirm-copper") {
          patch.mutate({ lineId: active.id, confirm_stale_copper: true });
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, bulkGreen, move, patch]);

  async function copyWhatsApp() {
    if (!data?.whatsapp_summary) {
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
  }

  async function downloadPdf() {
    if (!data) return;
    setPdfBusy(true);
    try {
      saveFile((await fetchQuotePdf(data)).file);
      await queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] });
      setToast({ kind: "ok", text: "PDF descargado correctamente." });
    } catch (error) {
      setToast({
        kind: "error",
        text: error instanceof Error ? error.message : "No se pudo exportar el PDF. Reintenta.",
      });
    } finally {
      setPdfBusy(false);
    }
  }

  if (workspace.isLoading) {
    return (
      <main className="p-4" data-testid="quote-workbench-loading">
        <TableSkeleton rows={8} columns={8} />
      </main>
    );
  }
  if (workspace.error || !data) {
    const message =
      (workspace.error as Error | undefined)?.message ||
      "No se pudo cargar la cotización. Revisa tu conexión e inténtalo de nuevo.";
    return (
      <main className="mx-auto max-w-xl space-y-3 p-6" data-testid="quote-workbench-error">
        <AlertBanner>{message}</AlertBanner>
        <ActionButton variant="secondary" onClick={() => void workspace.refetch()}>
          Reintentar
        </ActionButton>
      </main>
    );
  }

  const originalMedia = originalMediaFile(data.rfq.source_files);
  const isDocument = data.source_preview.kind === "DOCUMENT" || Boolean(originalMedia);
  // A photo, PDF, or inbound email opens with its original visible beside the lines.
  const sourceOpen =
    sourceToggle ??
    shouldOpenOriginalByDefault({
      channel: data.rfq.channel,
      previewKind: data.source_preview.kind,
      hasMedia: Boolean(originalMedia),
    });
  const sourceLabel = originalSourceLabel({
    channel: data.rfq.channel,
    previewKind: data.source_preview.kind,
    media: originalMedia,
  });
  const draft = data.quote.status === "DRAFT";
  const creditAcknowledged = Boolean(data.credit_hold && data.credit_hold.status === creditAck);
  // The server checks the acknowledgement again when the quote is approved.
  const blocked = pendingGates(data, creditAcknowledged);
  const step = nextStep(data, creditAcknowledged);
  const canApprove = draft && blocked.length === 0 && !patch.isPending;

  function reviewLines() {
    const lineId = step.lineIds[0];
    if (!lineId) return;
    setLane(partitioned.exceptions.some((line) => line.id === lineId) ? "EXCEPTION" : "ALL");
    setActiveId(lineId);
    setShownLine({ id: lineId });
  }

  return (
    <main className="flex flex-col lg:h-[calc(100vh-56px)]" data-testid="quote-workbench">
      <WorkbenchHeader
        data={data}
        step={step}
        copied={copied}
        pdfBusy={pdfBusy}
        bulkBusy={bulkGreen.isPending}
        approveBusy={approve.isPending}
        canApprove={canApprove}
        blockedMessages={blocked.map((gate) => gate.message)}
        onPdf={() => void downloadPdf()}
        onCopyWhatsApp={() => void copyWhatsApp()}
        onBulkGreen={() => bulkGreen.mutate()}
        onApprove={() => approve.mutate()}
        onLinesAdded={(firstLineId) => {
          setToast({ kind: "ok", text: "Partidas agregadas. Revisa las que tengan avisos antes de aprobar." });
          setLane("ALL");
          if (firstLineId) {
            setActiveId(firstLineId);
            setShownLine({ id: firstLineId });
          }
        }}
        onReviewLines={reviewLines}
        onReviewCredit={() => document.getElementById(CREDIT_ACK_ID)?.focus()}
      />

      {data.credit_hold ? (
        <div className="border-b px-4 py-2">
          <CreditHoldNotice
            hold={data.credit_hold}
            checked={creditAcknowledged}
            onCheck={draft ? (checked) => setCreditAck(checked ? data.credit_hold!.status : null) : undefined}
          />
        </div>
      ) : null}
      {blocked.length > 0 ? (
        <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-950">
          Para aprobar falta: {blocked.map((gate) => gate.message).join(" · ")}
        </div>
      ) : null}
      {data.source_preview.warnings?.length ? (
        <div
          role="status"
          data-testid="source-warnings"
          className="max-h-32 overflow-auto border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-950"
        >
          <p className="font-semibold">No todo lo recibido entró en la cotización:</p>
          <ul className="list-disc pl-5">
            {data.source_preview.warnings.map((warning, idx) => (
              <li key={idx}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {toast ? (
        <div className="border-b px-4 py-2">
          <AlertBanner tone={toast.kind === "error" ? "error" : "notice"}>{toast.text}</AlertBanner>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {sourceOpen ? (
          <section
            data-testid="source-beside-lines"
            className={`overflow-auto border-b border-slate-200 bg-white lg:w-[min(42%,520px)] lg:shrink-0 lg:border-b-0 lg:border-r ${
              isDocument ? "max-h-[55vh] lg:max-h-none" : "max-h-56 lg:max-h-none"
            }`}
          >
            <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2 text-[11px] uppercase tracking-wide text-slate-500">
              <span>
                {sourceLabel} · {SOURCE_KIND_LABEL[data.source_preview.kind]}
              </span>
              <button className="normal-case tracking-normal text-copper-700 underline" onClick={() => setSourceToggle(false)}>
                Ocultar
              </button>
            </div>
            <SourcePane
              rfqId={rfqId}
              preview={data.source_preview}
              originalMedia={originalMedia}
              active={active}
              onSelectLine={(lineNumber) => {
                const hit = lines.find((line) => line.line_number === lineNumber);
                if (!hit) return;
                setActiveId(hit.id);
                if (!visible.some((line) => line.id === hit.id)) setLane("ALL");
              }}
            />
          </section>
        ) : null}
        <div className="relative flex min-h-0 min-w-0 flex-1">
          <BomReviewTable
            data={data}
            lane={lane}
            visible={visible}
            exceptionCount={partitioned.exceptions.length}
            greenCount={partitioned.greens.length}
            showGreens={showGreens}
            activeId={active?.id ?? null}
            busyLine={busyLine}
            pin={pin}
            reason={reason}
            sandboxMode={Boolean(session.data?.sandbox_mode)}
            sourceOpen={sourceOpen}
            onToggleSource={() => setSourceToggle(!sourceOpen)}
            onLane={setLane}
            onToggleGreens={() => setShowGreens((open) => !open)}
            onSelect={setActiveId}
            onOpenMatch={(lineId) => {
              setActiveId(lineId);
              setDrawerOpen(true);
            }}
            onPatch={(payload) => patch.mutate(payload)}
            onPin={setPin}
            onReason={setReason}
          />
        </div>
        <TotalsPanel
          rfqId={rfqId}
          data={data}
          onChanged={() => queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] })}
        />
      </div>

      <MatchDrawer
        open={drawerOpen}
        line={active}
        tab={drawerTab}
        catalogQ={catalogQ}
        catalogBusy={catalog.isFetching || catalogQ !== debouncedQ}
        catalogError={
          catalog.error
            ? (catalog.error as Error).message || "No se pudo buscar el catálogo. Reintenta."
            : null
        }
        catalogItems={catalogItems}
        patchBusy={patch.isPending}
        onClose={() => setDrawerOpen(false)}
        onTab={setDrawerTab}
        onCatalogQ={setCatalogQ}
        onSelectSku={(skuId, matchType) => {
          if (!active) return;
          patch.mutate({ lineId: active.id, matched_sku_id: skuId, match_type: matchType });
        }}
        onConfirmNom={() => {
          if (!active) return;
          patch.mutate({ lineId: active.id, confirm_equivalent_nom_disclaimer: true });
        }}
        onPorCotizar={() => {
          if (!active) return;
          patch.mutate({ lineId: active.id, status_override: "POR_COTIZAR" });
        }}
        onRestore={() => {
          if (!active) return;
          patch.mutate({ lineId: active.id, status_override: "ACTIVE" });
        }}
        onDiscard={() => {
          if (!active) return;
          patch.mutate({ lineId: active.id, discard_line: true });
        }}
      />
    </main>
  );
}
