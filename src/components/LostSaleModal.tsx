"use client";

import { useMemo, useState } from "react";
import { ActionButton } from "@/components/ui/action-button";
import { Dialog } from "@/components/ui/dialog";
import { AlertBanner } from "@/components/ui/feedback";
import { MoneyCell } from "@/components/ui/money-cell";
import { newIdempotencyKey } from "@/lib/api-client";
import type { RfqWorkspaceResponse, WorkspaceQuoteLine } from "@/lib/types";

const REASONS = [
  { id: "PRECIO", label: "Precio" },
  { id: "SIN_STOCK", label: "Sin stock" },
  { id: "TIEMPO_RESPUESTA", label: "Tiempo de respuesta" },
  { id: "MARCA_ESPECIFICACION", label: "Marca / especificación" },
  { id: "CREDITO_CONDICIONES", label: "Crédito / condiciones" },
  { id: "PROYECTO_CANCELADO", label: "Proyecto cancelado" },
  { id: "OTRO", label: "Otro" },
] as const;

type ReasonId = (typeof REASONS)[number]["id"];

export function LostSaleModal({
  rfqId,
  workspace,
  line,
  onClose,
  onSaved,
}: {
  rfqId: string;
  workspace: RfqWorkspaceResponse;
  line?: WorkspaceQuoteLine | null;
  onClose: () => void;
  onSaved: () => Promise<unknown> | unknown;
}) {
  const [reason, setReason] = useState<ReasonId>("PRECIO");
  const [competitor, setCompetitor] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const scope = line ? "LINE" : "QUOTE";
  const snapshotAmount = line ? line.line_total : workspace.totals.grand_total;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {
        scope,
        reason,
      };
      if (line) payload.line_id = line.id;
      if (competitor.trim()) payload.competitor_price_mxn = competitor.trim();
      if (note.trim()) payload.note = note.trim();
      const response = await fetch(`/api/rfqs/${rfqId}/lost`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": newIdempotencyKey(),
        },
        body: JSON.stringify(payload),
      });
      const body = (await response.json().catch(() => null)) as
        | { message?: string; error?: { message?: string }; event?: { lost_amount_centavos?: number } }
        | null;
      if (!response.ok) {
        throw new Error(body?.error?.message ?? "No se pudo registrar la pérdida");
      }
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo registrar la pérdida");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      title={line ? "Línea perdida" : "Marcar como perdida"}
      description={`El monto se toma del snapshot de precios del servidor${
        line ? " (importe de línea)" : " (total con IVA)"
      }.`}
      closeDisabled={busy}
      onClose={onClose}
    >
      <p className="text-sm text-slate-600">
        Snapshot: <MoneyCell amount={snapshotAmount} currency={workspace.totals.currency} />
      </p>
      <fieldset className="mt-4 space-y-2">
        <legend className="text-xs uppercase tracking-wide text-slate-500">Motivo</legend>
        {REASONS.map((item) => (
          <label key={item.id} className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="lost-reason"
              checked={reason === item.id}
              onChange={() => setReason(item.id)}
            />
            {item.label}
          </label>
        ))}
      </fieldset>

      <label className="mt-4 block text-sm">
        Precio de competencia (MXN, opcional)
        <input
          className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1"
          inputMode="decimal"
          placeholder="1850.50"
          value={competitor}
          onChange={(event) => setCompetitor(event.target.value)}
        />
      </label>
      <label className="mt-3 block text-sm">
        Nota corta (opcional)
        <input
          className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1"
          maxLength={280}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>

      {error ? (
        <div className="mt-3">
          <AlertBanner>{error}</AlertBanner>
        </div>
      ) : null}

      <div className="mt-4 flex justify-end gap-2">
        <ActionButton variant="secondary" onClick={onClose} disabled={busy}>
          Cancelar
        </ActionButton>
        <ActionButton variant="danger" busy={busy} busyLabel="Guardando…" onClick={() => void submit()}>
          Registrar pérdida
        </ActionButton>
      </div>
    </Dialog>
  );
}

export function LostSaleCapture({
  rfqId,
  workspace,
  onChanged,
}: {
  rfqId: string;
  workspace: RfqWorkspaceResponse;
  onChanged: () => Promise<unknown> | unknown;
}) {
  const [open, setOpen] = useState<"QUOTE" | string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pricedLines = useMemo(
    () =>
      workspace.quote_lines.filter(
        (line) =>
          line.status_override !== "DISCARDED" &&
          line.status_override !== "POR_COTIZAR" &&
          Boolean(line.matched_sku_id) &&
          line.line_total > 0,
      ),
    [workspace.quote_lines],
  );

  const canSend = workspace.quote.status === "APPROVED";
  const canLoseQuote = workspace.quote.status === "SENT";
  const canLoseLine = workspace.quote.status === "SENT" || workspace.quote.status === "WON";
  const activeLine =
    typeof open === "string" && open !== "QUOTE" ? pricedLines.find((line) => line.id === open) ?? null : null;

  async function markSent() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch(`/api/rfqs/${rfqId}/send`, {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey() },
      });
      const payload = (await response.json().catch(() => null)) as
        | { message?: string; error?: { message?: string } }
        | null;
      if (!response.ok) {
        throw new Error(payload?.error?.message ?? "No se pudo marcar la cotización como enviada");
      }
      setMessage(payload?.message ?? "Cotización marcada como enviada.");
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo marcar como enviada");
    } finally {
      setBusy(false);
    }
  }

  if (
    workspace.quote.status !== "APPROVED" &&
    workspace.quote.status !== "SENT" &&
    workspace.quote.status !== "WON" &&
    workspace.quote.status !== "LOST"
  ) {
    return null;
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-panel">
      <h3 className="font-semibold text-ink-950">Seguimiento de pérdida</h3>
      <p className="mt-1 text-sm text-slate-600">
        APPROVED, SENT, WON, LOST y la exportación ERP son eventos distintos. El ERP no guarda el motivo de
        pérdida; VoltQuote sí, con el monto exacto del snapshot de precios.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {canSend ? (
          <ActionButton busy={busy} busyLabel="Marcando…" onClick={() => void markSent()}>
            Marcar como enviada
          </ActionButton>
        ) : null}
        {canLoseQuote ? (
          <ActionButton variant="danger" onClick={() => setOpen("QUOTE")}>
            Marcar como perdida
          </ActionButton>
        ) : null}
      </div>
      {workspace.quote.status === "LOST" ? (
        <p className="mt-2 text-sm text-rose-800">
          Esta cotización está perdida
          {workspace.quote.loss_reason ? ` · ${workspace.quote.loss_reason}` : ""}.
        </p>
      ) : null}
      {canLoseLine ? (
        <ul className="mt-3 space-y-2 text-sm">
          {pricedLines.map((line) => (
            <li key={line.id} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2">
              <span>
                #{line.line_number} · {line.sku?.erp_code ?? "SKU"} ·{" "}
                <MoneyCell amount={line.line_total} currency={workspace.totals.currency} />
              </span>
              <button className="underline" onClick={() => setOpen(line.id)}>
                Línea perdida
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {message ? (
        <div className="mt-2">
          <AlertBanner tone="notice">{message}</AlertBanner>
        </div>
      ) : null}
      {error ? (
        <div className="mt-2">
          <AlertBanner>{error}</AlertBanner>
        </div>
      ) : null}
      {open ? (
        <LostSaleModal
          rfqId={rfqId}
          workspace={workspace}
          line={open === "QUOTE" ? null : activeLine}
          onClose={() => setOpen(null)}
          onSaved={async () => {
            setMessage(open === "QUOTE" ? "Cotización marcada como perdida." : "Línea registrada como perdida.");
            await onChanged();
          }}
        />
      ) : null}
    </section>
  );
}
