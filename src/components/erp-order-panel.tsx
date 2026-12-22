"use client";

import { useState } from "react";
import { pricedOrderLineCount } from "@/components/confirm-order-action";
import { ActionButton } from "@/components/ui/action-button";
import { AlertBanner } from "@/components/ui/feedback";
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

  const pricedCount = pricedOrderLineCount(workspace);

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
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      anchor.click();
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

  if (workspace.quote.status !== "WON") return null;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-panel">
      <h3 className="font-semibold text-ink-950">Pedido de Venta a ERP</h3>
      <p className="mt-1 text-sm text-slate-600">
        Descarga el archivo de importación. VoltQuote no escribe tablas del ERP ni timbra CFDI 4.0. El timbrado
        permanece en Microsip, CONTPAQi o Aspel SAE.
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="text-sm">
          <span className="mb-1 block text-xs uppercase tracking-wide text-slate-500">Formato ERP</span>
          <select
            className="rounded-lg border border-slate-300 px-2 py-2 text-sm"
            disabled={busy}
            value={format}
            onChange={(event) => setFormat(event.target.value as (typeof FORMATS)[number]["id"])}
          >
            {FORMATS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <ActionButton disabled={pricedCount === 0 || busy} busy={busy} onClick={() => void exportOrder()}>
          Exportar pedido a ERP
        </ActionButton>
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
          Las partidas pendientes y descartadas quedan fuera del archivo.
        </p>
      )}
      <p className="mt-2 text-sm text-emerald-800">Esta cotización ya está marcada como Ganada.</p>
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
    </section>
  );
}
