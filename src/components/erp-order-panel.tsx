"use client";

import { useState } from "react";
import { newIdempotencyKey } from "@/lib/api-client";
import type { RfqWorkspaceResponse } from "@/lib/types";

const FORMATS = [
  { id: "MICROSIP", label: "Microsip" },
  { id: "CONTPAQI", label: "CONTPAQi Comercial" },
  { id: "ASPEL_SAE", label: "Aspel SAE" },
] as const;

export function ErpOrderPanel({
  rfqId,
  workspace,
  onChanged,
}: {
  rfqId: string;
  workspace: RfqWorkspaceResponse;
  onChanged: () => Promise<unknown> | unknown;
}) {
  const [format, setFormat] = useState<(typeof FORMATS)[number]["id"]>("MICROSIP");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canWin = workspace.quote.status === "APPROVED" || workspace.quote.status === "SENT";
  const canExport =
    workspace.quote.status === "APPROVED" ||
    workspace.quote.status === "SENT" ||
    workspace.quote.status === "WON";
  const pricedCount = workspace.quote_lines.filter(
    (line) => line.status_override !== "POR_COTIZAR" && line.matched_sku_id && line.unit_net_price > 0,
  ).length;

  async function markWon() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch(`/api/rfqs/${rfqId}/won`, {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey() },
      });
      const payload = (await response.json().catch(() => null)) as
        | { message?: string; error?: { message?: string } }
        | null;
      if (!response.ok) {
        throw new Error(payload?.error?.message ?? "No se pudo marcar la cotización como Ganada");
      }
      setMessage(payload?.message ?? "Cotización marcada como Ganada.");
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo marcar como Ganada");
    } finally {
      setBusy(false);
    }
  }

  async function exportOrder() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch(`/api/rfqs/${rfqId}/export/erp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": newIdempotencyKey(),
        },
        body: JSON.stringify({ format }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(payload?.error?.message ?? "No se pudo exportar el pedido");
      }
      const blob = await response.blob();
      const disposition = response.headers.get("content-disposition") ?? "";
      const match = disposition.match(/filename="([^"]+)"/);
      const filename = match?.[1] ?? `pedido-${workspace.quote.folio}.txt`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      const confirmation = response.headers.get("x-voltquote-export-confirmation");
      setMessage(
        confirmation
          ? decodeURIComponent(confirmation)
          : `Pedido de Venta ${workspace.quote.folio} exportado. Impórtalo en tu ERP.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo exportar el pedido");
    } finally {
      setBusy(false);
    }
  }

  if (!canExport) return null;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <h3 className="font-semibold">Pedido de Venta a ERP</h3>
      <p className="mt-1 text-sm text-slate-600">
        Marca la cotización como Ganada y descarga el archivo de importación. VoltQuote no escribe tablas
        del ERP ni timbra CFDI 4.0; el timbrado permanece en Microsip, CONTPAQi o Aspel SAE.
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="text-sm">
          <span className="mb-1 block text-xs uppercase tracking-wide text-slate-500">Formato ERP</span>
          <select
            className="rounded border border-slate-300 px-2 py-2 text-sm"
            value={format}
            onChange={(e) => setFormat(e.target.value as (typeof FORMATS)[number]["id"])}
          >
            {FORMATS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <button
          className="rounded bg-emerald-700 px-3 py-2 text-sm text-white disabled:opacity-40"
          disabled={!canWin || busy}
          onClick={() => void markWon()}
        >
          Marcar como Ganada
        </button>
        <button
          className="rounded bg-ink-950 px-3 py-2 text-sm text-white disabled:opacity-40"
          disabled={!canExport || pricedCount === 0 || busy}
          onClick={() => void exportOrder()}
        >
          Exportar Pedido a ERP
        </button>
      </div>
      {pricedCount === 0 ? (
        <p className="mt-2 text-sm text-amber-800">
          No hay partidas cotizadas. Las líneas Por Cotizar se omiten y no se puede exportar un pedido vacío.
        </p>
      ) : (
        <p className="mt-2 text-xs text-slate-500">
          {pricedCount === 1
            ? "Se exportará 1 partida cotizada."
            : `Se exportarán ${pricedCount} partidas cotizadas.`}{" "}
          Las líneas Por Cotizar quedan fuera del archivo.
        </p>
      )}
      {workspace.quote.status === "WON" ? (
        <p className="mt-2 text-sm text-emerald-800">Esta cotización ya está marcada como Ganada.</p>
      ) : null}
      {message ? <p className="mt-2 text-sm text-emerald-800">{message}</p> : null}
      {error ? <p className="mt-2 text-sm text-rose-700">{error}</p> : null}
    </section>
  );
}
