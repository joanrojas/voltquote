"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ActionButton } from "@/components/ui/action-button";
import { MoneyCell } from "@/components/ui/money-cell";
import { StatusBadge, quoteStatusTone } from "@/components/ui/status-badge";
import { quoteSla } from "@/components/inbox/quote-queue";
import { copperTtlLabel, formatPct } from "@/lib/money";
import type { RfqWorkspaceResponse } from "@/lib/types";
import { quoteLabel } from "@/lib/quote-revision-view";
import { AddLinesControl } from "./add-lines-control";
import { CustomerControl } from "./customer-control";
import { ProjectControl } from "./project-control";
import { QUOTE_STATUS_LABEL, bulkGreenShortcut, channelLabel, oldestCopperAgeHours } from "./workbench-utils";

export function WorkbenchHeader({
  data,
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
}: {
  data: RfqWorkspaceResponse;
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
}) {
  const [shortcut, setShortcut] = useState("Ctrl+Enter");
  useEffect(() => setShortcut(bulkGreenShortcut(navigator.userAgent)), []);
  const sla = quoteSla(data.quote.status, data.rfq.received_at);
  const copperAge = oldestCopperAgeHours(data.quote_lines);
  const copperLabel = copperTtlLabel(copperAge, data.distributor.copper_ttl_hours);
  const approved =
    data.quote.status === "APPROVED" || data.quote.status === "SENT" || data.quote.status === "WON";
  const red = data.quote_lines.filter((line) => line.traffic_light === "RED" && line.status_override === "ACTIVE").length;
  const yellow = data.quote_lines.filter(
    (line) => line.traffic_light === "YELLOW" && line.status_override === "ACTIVE",
  ).length;
  const green = data.quote_lines.filter(
    (line) => line.traffic_light === "GREEN" && line.status_override === "ACTIVE",
  ).length;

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
              <StatusBadge tone={sla.tone} title="SLA de primera respuesta: 3 minutos">
                {sla.label}
              </StatusBadge>
            ) : null}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <h2 className="min-w-0 truncate text-lg font-semibold text-ink-950">
              {data.customer?.legal_name ?? "Cliente sin asignar"}
            </h2>
            <CustomerControl data={data} />
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <ProjectControl data={data} />
            {data.customer?.segment ? (
              <span className="rounded bg-slate-100 px-2 py-0.5">{data.customer.segment}</span>
            ) : null}
            <span className="rounded bg-slate-100 px-2 py-0.5">
              {data.quote.currency} · TC USD ${data.totals.fx_rate_applied}
            </span>
            <span className="flex items-center gap-1">
              <StatusBadge tone="red" title="Bloqueadas">{red}</StatusBadge>
              <StatusBadge tone="yellow" title="Por revisar">{yellow}</StatusBadge>
              <StatusBadge tone="green" title="Verdes">{green}</StatusBadge>
            </span>
            {copperLabel ? (
              <StatusBadge
                className="max-w-full whitespace-normal"
                tone={copperAge !== null && copperAge > data.distributor.copper_ttl_hours ? "sla-warn" : "sla-ok"}
              >
                {copperLabel}
              </StatusBadge>
            ) : (
              <StatusBadge tone="neutral">Sin cobre</StatusBadge>
            )}
          </div>
        </div>
        <div className="flex flex-col items-end gap-2">
          <div className="text-right text-sm">
            <div className="flex items-center justify-end gap-2">
              <MoneyCell amount={data.totals.subtotal} currency={data.totals.currency} />
              <span>+ IVA</span>
              <MoneyCell amount={data.totals.iva_amount} currency={data.totals.currency} />
              <span>=</span>
              <MoneyCell amount={data.totals.grand_total} currency={data.totals.currency} className="text-base" />
            </div>
            <p className="mt-1 text-xs text-slate-500">Margen {formatPct(data.totals.overall_margin_pct)}</p>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <AddLinesControl data={data} onAdded={onLinesAdded} />
            <ActionButton
              variant="secondary"
              busy={bulkBusy}
              busyLabel="Aprobando verdes…"
              disabled={
                data.quote.status !== "DRAFT" ||
                data.quote_lines.every(
                  (line) =>
                    line.traffic_light !== "GREEN" ||
                    line.status_override !== "ACTIVE" ||
                    Boolean(line.green_confirmed_by_user_id),
                )
              }
              onClick={onBulkGreen}
            >
              Aprobar Verdes ({shortcut})
            </ActionButton>
            <ActionButton
              busy={approveBusy}
              busyLabel="Aprobando…"
              disabled={!canApprove}
              title={blockedMessages.join(" · ")}
              onClick={onApprove}
            >
              Aprobar y Generar Cotización
            </ActionButton>
            <Link className="inline-flex items-center text-sm text-copper-700 underline" href={`/rfqs/${data.rfq.id}/preview`}>
              Vista previa
            </Link>
            <ActionButton variant="secondary" disabled={!approved || pdfBusy} busy={pdfBusy} busyLabel="Generando PDF…" onClick={onPdf}>
              Descargar PDF
            </ActionButton>
            <ActionButton
              variant="copper"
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
