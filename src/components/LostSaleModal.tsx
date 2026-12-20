"use client";

import { useMemo, useState } from "react";
import { newIdempotencyKey } from "@/lib/api-client";
import { formatMxn } from "@/lib/money";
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
  const snapshotLabel = line
    ? formatMxn(line.line_total)
    : formatMxn(workspace.totals.grand_total);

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
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/50 p-4">
      <div className="w-full max-w-lg rounded-xl bg-white p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold">
              {line ? "Línea perdida" : "Marcar como perdida"}
            </h3>
            <p className="mt-1 text-sm text-slate-600">
              El monto se toma del snapshot de precios del servidor: {snapshotLabel}
              {line ? " (importe de línea)" : " (total con IVA)"}.
            </p>
          </div>
          <button className="text-sm underline" onClick={onClose}>
            Cerrar
          </button>
        </div>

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
            className="mt-1 w-full rounded border px-2 py-1"
            inputMode="decimal"
            placeholder="1850.50"
            value={competitor}
            onChange={(e) => setCompetitor(e.target.value)}
          />
        </label>
        <label className="mt-3 block text-sm">
          Nota corta (opcional)
          <input
            className="mt-1 w-full rounded border px-2 py-1"
            maxLength={280}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>

        {error ? <p className="mt-3 text-sm text-rose-700">{error}</p> : null}

        <div className="mt-4 flex justify-end gap-2">
          <button className="rounded border px-3 py-2 text-sm" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button
            className="rounded bg-rose-700 px-3 py-2 text-sm text-white disabled:opacity-40"
            onClick={() => void submit()}
            disabled={busy}
          >
            {busy ? "Guardando…" : "Registrar pérdida"}
          </button>
        </div>
      </div>
    </div>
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
    typeof open === "string" && open !== "QUOTE"
      ? pricedLines.find((line) => line.id === open) ?? null
      : null;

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
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <h3 className="font-semibold">Seguimiento de pérdida</h3>
      <p className="mt-1 text-sm text-slate-600">
        APPROVED, SENT, WON, LOST y la exportación ERP son eventos distintos. El ERP no guarda el motivo de
        pérdida; VoltQuote sí, con el monto exacto del snapshot de precios.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {canSend ? (
          <button
            className="rounded bg-ink-950 px-3 py-2 text-sm text-white disabled:opacity-40"
            disabled={busy}
            onClick={() => void markSent()}
          >
            Marcar como enviada
          </button>
        ) : null}
        {canLoseQuote ? (
          <button
            className="rounded bg-rose-700 px-3 py-2 text-sm text-white"
            onClick={() => setOpen("QUOTE")}
          >
            Marcar como perdida
          </button>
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
            <li key={line.id} className="flex items-center justify-between gap-3 rounded border px-3 py-2">
              <span>
                #{line.line_number} · {line.sku?.erp_code ?? "SKU"} · {formatMxn(line.line_total)}
              </span>
              <button className="underline" onClick={() => setOpen(line.id)}>
                Línea perdida
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {message ? <p className="mt-2 text-sm text-emerald-800">{message}</p> : null}
      {error ? <p className="mt-2 text-sm text-rose-700">{error}</p> : null}
      {open ? (
        <LostSaleModal
          rfqId={rfqId}
          workspace={workspace}
          line={open === "QUOTE" ? null : activeLine}
          onClose={() => setOpen(null)}
          onSaved={async () => {
            setMessage(
              open === "QUOTE"
                ? "Cotización marcada como perdida."
                : "Línea registrada como perdida.",
            );
            await onChanged();
          }}
        />
      ) : null}
    </section>
  );
}