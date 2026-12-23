"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ActionButton } from "@/components/ui/action-button";
import { StatusBadge, quoteStatusTone } from "@/components/ui/status-badge";
import { FIRST_RESPONSE_GOAL, quoteSla } from "@/components/inbox/quote-queue";
import { copperTtlLabel } from "@/lib/money";
import type { RfqWorkspaceResponse } from "@/lib/types";
import { quoteLabel } from "@/lib/quote-revision-view";
import { AddLinesControl } from "./add-lines-control";
import { CustomerControl } from "./customer-control";
import { reviewLinesLabel, type NextStep } from "./next-step";
import { ProjectControl } from "./project-control";
import {
  QUOTE_STATUS_LABEL,
  bulkGreenShortcut,
  channelLabel,
  oldestCopperAgeHours,
  segmentLabel,
} from "./workbench-utils";

export function WorkbenchHeader({
  data,
  step,
  copied,
  pdfBusy,
  bulkBusy,
  approveBusy,
  canApprove,
  blockedMessages,
  onPdf,
  onCopyWhatsApp,
  onBulkGreen,
  onApprove,
  onLinesAdded,
  onReviewLines,
  onReviewCredit,
}: {
  data: RfqWorkspaceResponse;
  step: NextStep;
  copied: boolean;
  pdfBusy: boolean;
  bulkBusy: boolean;
  approveBusy: boolean;
  canApprove: boolean;
  blockedMessages: string[];
  onPdf: () => void;
  onCopyWhatsApp: () => void;
  onBulkGreen: () => void;
  onApprove: () => void;
  onLinesAdded: (firstLineId: string | null) => void;
  onReviewLines: () => void;
  onReviewCredit: () => void;
}) {
  const [shortcut, setShortcut] = useState("Ctrl+Enter");
  useEffect(() => setShortcut(bulkGreenShortcut(navigator.userAgent)), []);
  const sla = quoteSla(data.quote.status, data.rfq.received_at);
  const copperAge = oldestCopperAgeHours(data.quote_lines);
  const copperLabel = copperTtlLabel(copperAge, data.distributor.copper_ttl_hours);
  const approved =
    data.quote.status === "APPROVED" || data.quote.status === "SENT" || data.quote.status === "WON";
  const draft = data.quote.status === "DRAFT";
  const approveButton = (
    <ActionButton
      variant={step.id === "approve" ? "primary" : "secondary"}
      className={step.id === "approve" ? "w-full" : ""}
      busy={approveBusy}
      busyLabel="Aprobando…"
      disabled={!canApprove}
      title={blockedMessages.join(" · ")}
      onClick={onApprove}
    >
      Aprobar y Generar Cotización
    </ActionButton>
  );

  return (
    <header className="border-b border-slate-200 bg-white px-4 py-3" data-testid="workbench-header">
      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_auto]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Link href="/" className="text-copper-700 underline">
              Bandeja
            </Link>
            <span className="font-mono text-sm font-semibold text-ink-950">{quoteLabel(data.quote.folio, data.revision)}</span>
            <StatusBadge tone={quoteStatusTone(data.quote.status)}>
              {QUOTE_STATUS_LABEL[data.quote.status] ?? data.quote.status}
            </StatusBadge>
            <StatusBadge tone="neutral">{channelLabel(data.rfq.channel)}</StatusBadge>
            <StatusBadge tone="neutral">Rev. {data.revision ?? 1}</StatusBadge>
            {sla ? (
              <StatusBadge tone={sla.tone} title={FIRST_RESPONSE_GOAL}>
                {sla.label}
              </StatusBadge>
            ) : null}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <h2 className="min-w-0 truncate text-lg font-semibold text-ink-950">
              {data.customer?.legal_name ?? "Cliente sin asignar"}
            </h2>
            {step.id === "assign-customer" ? null : <CustomerControl data={data} />}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <ProjectControl data={data} />
            {data.customer?.segment ? (
              <span className="rounded bg-slate-100 px-2 py-0.5">{segmentLabel(data.customer.segment)}</span>
            ) : null}
            {copperLabel ? (
              <StatusBadge
                className="max-w-full whitespace-normal"
                tone={copperAge !== null && copperAge > data.distributor.copper_ttl_hours ? "sla-warn" : "sla-ok"}
              >
                {copperLabel}
              </StatusBadge>
            ) : null}
          </div>
        </div>
        <div className="flex flex-col gap-2 lg:items-end">
          {draft ? (
            <div className="w-full sm:w-auto sm:min-w-64" data-testid="workbench-next-step">
              {step.id === "assign-customer" ? <CustomerControl data={data} /> : null}
              {step.id === "review-lines" ? (
                <ActionButton className="w-full" onClick={onReviewLines}>
                  {reviewLinesLabel(step.lineIds.length)}
                </ActionButton>
              ) : null}
              {step.id === "add-lines" ? <AddLinesControl data={data} primary onAdded={onLinesAdded} /> : null}
              {step.id === "review-credit" ? (
                <ActionButton className="w-full" onClick={onReviewCredit}>
                  Revisar aviso de crédito
                </ActionButton>
              ) : null}
              {step.id === "approve" ? approveButton : null}
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2 lg:justify-end">
            {step.id === "add-lines" ? null : <AddLinesControl data={data} onAdded={onLinesAdded} />}
            {draft ? (
              <ActionButton
                variant="secondary"
                busy={bulkBusy}
                busyLabel="Aprobando verdes…"
                disabled={
                  data.quote_lines.every(
                    (line) =>
                      line.traffic_light !== "GREEN" ||
                      line.status_override !== "ACTIVE" ||
                      Boolean(line.green_confirmed_by_user_id),
                  )
                }
                onClick={onBulkGreen}
              >
                Aprobar Verdes <span className="ml-1 hidden md:inline">({shortcut})</span>
              </ActionButton>
            ) : null}
            {draft && step.id !== "approve" ? approveButton : null}
            <Link className="inline-flex items-center text-sm text-copper-700 underline" href={`/rfqs/${data.rfq.id}/preview`}>
              Vista previa
            </Link>
            <ActionButton variant="secondary" disabled={!approved || pdfBusy} busy={pdfBusy} busyLabel="Generando PDF…" onClick={onPdf}>
              Descargar PDF
            </ActionButton>
            <ActionButton
              variant="secondary"
              disabled={!approved || !data.whatsapp_summary}
              title={approved ? undefined : "Aprueba la cotización para copiar el mensaje al comprador"}
              onClick={onCopyWhatsApp}
            >
              {copied ? "Copiado" : "Copiar para WhatsApp"}
            </ActionButton>
          </div>
        </div>
      </div>
    </header>
  );
}
