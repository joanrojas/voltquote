"use client";

import { useState } from "react";
import { ActionButton } from "@/components/ui/action-button";
import { Dialog } from "@/components/ui/dialog";
import { AlertBanner } from "@/components/ui/feedback";
import { MoneyCell } from "@/components/ui/money-cell";
import { api, newIdempotencyKey } from "@/lib/api-client";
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
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canWin = workspace.quote.status === "APPROVED" || workspace.quote.status === "SENT";
  const pricedCount = workspace.quote_lines.filter(
    (line) =>
      line.status_override === "ACTIVE" &&
      line.matched_sku_id &&
      line.sku?.erp_code &&
      line.unit_net_price > 0 &&
      line.line_total > 0,
  ).length;

  async function markWon() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/rfqs/${rfqId}/won`, {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey() },
      });
      setConfirmOpen(false);
      await onChanged();
    } catch (err) {
      setError(
        err instanceof Error && "status" in err
          ? `${err.message} Actualiza la cotización y vuelve a intentarlo.`
          : "No se pudo verificar el pedido. Revisa tu conexión y actualiza la cotización.",
      );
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

  if (canWin) {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-panel">
        <h3 className="font-semibold text-ink-950">Confirmación del comprador</h3>
        <p className="mt-1 text-sm text-slate-600">
          El Pedido de Venta al ERP se habilita solo después de confirmar que el comprador aceptó la cotización.
        </p>
        <ActionButton
          variant="copper"
          className="mt-3"
          disabled={busy}
          aria-haspopup="dialog"
          onClick={() => {
            setError(null);
            setConfirmOpen(true);
          }}
        >
          Confirmar pedido
        </ActionButton>
        <Dialog
          open={confirmOpen}
          title="¿El comprador confirmó el pedido?"
          description="Las partidas pendientes y descartadas quedarán fuera del pedido."
          closeDisabled={busy}
          onClose={() => {
            if (!busy) setConfirmOpen(false);
          }}
        >
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt>Comprador</dt>
            <dd>{workspace.customer?.legal_name ?? "Sin identificar"}</dd>
            <dt>Folio</dt>
            <dd>{workspace.quote.folio}</dd>
            <dt>Partidas incluidas</dt>
            <dd>{pricedCount}</dd>
            <dt>Total</dt>
            <dd className="font-semibold">
              <MoneyCell amount={workspace.totals.grand_total} currency={workspace.totals.currency} />
            </dd>
          </dl>
          <p id="confirm-order-note" className="mt-3 text-sm text-slate-600">
            Las partidas pendientes y descartadas quedarán fuera del pedido.
          </p>
          {error ? (
            <div className="mt-2">
              <AlertBanner>{error}</AlertBanner>
            </div>
          ) : null}
          <div className="mt-5 flex flex-wrap justify-end gap-3">
            <ActionButton variant="secondary" disabled={busy} onClick={() => setConfirmOpen(false)}>
              Cancelar
            </ActionButton>
            <ActionButton variant="copper" busy={busy} busyLabel="Confirmando…" onClick={() => void markWon()}>
              Sí, confirmar pedido
            </ActionButton>
          </div>
        </Dialog>
      </section>
    );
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
