"use client";

import { useState } from "react";
import { ActionButton } from "@/components/ui/action-button";
import { Dialog } from "@/components/ui/dialog";
import { AlertBanner } from "@/components/ui/feedback";
import { MoneyCell } from "@/components/ui/money-cell";
import { api, newIdempotencyKey } from "@/lib/api-client";
import { quoteLabel } from "@/lib/quote-revision-view";
import type { RfqWorkspaceResponse } from "@/lib/types";

export function pricedOrderLineCount(workspace: RfqWorkspaceResponse): number {
  return workspace.quote_lines.filter(
    (line) =>
      line.status_override === "ACTIVE" &&
      line.matched_sku_id &&
      line.sku?.erp_code &&
      line.unit_net_price > 0 &&
      line.line_total > 0,
  ).length;
}

/** Marks the quote as won, only after the rep confirms that the buyer placed the order. */
export function ConfirmOrderAction({
  rfqId,
  workspace,
  label,
  variant,
  onChanged,
}: {
  rfqId: string;
  workspace: RfqWorkspaceResponse;
  label: string;
  variant: "primary" | "secondary";
  onChanged: () => Promise<unknown> | unknown;
}) {
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function markWon() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/rfqs/${rfqId}/won`, {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey() },
        body: JSON.stringify({ expected_revision: workspace.revision }),
      });
      setOpen(false);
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

  return (
    <>
      <ActionButton
        variant={variant}
        disabled={busy}
        aria-haspopup="dialog"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        {label}
      </ActionButton>
      <Dialog
        open={open}
        title="¿El comprador confirmó el pedido?"
        description="Las partidas pendientes y descartadas quedarán fuera del pedido."
        closeDisabled={busy}
        onClose={() => {
          if (!busy) setOpen(false);
        }}
      >
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          <dt>Comprador</dt>
          <dd>{workspace.customer?.legal_name ?? "Sin identificar"}</dd>
          <dt>Folio</dt>
          <dd>{quoteLabel(workspace.quote.folio, workspace.revision)}</dd>
          <dt>Partidas incluidas</dt>
          <dd>{pricedOrderLineCount(workspace)}</dd>
          <dt>Total</dt>
          <dd className="font-semibold">
            <MoneyCell amount={workspace.totals.grand_total} currency={workspace.totals.currency} />
          </dd>
        </dl>
        {error ? (
          <div className="mt-2">
            <AlertBanner>{error}</AlertBanner>
          </div>
        ) : null}
        <div className="mt-5 flex flex-wrap justify-end gap-3">
          <ActionButton variant="secondary" disabled={busy} onClick={() => setOpen(false)}>
            Cancelar
          </ActionButton>
          <ActionButton variant="primary" busy={busy} busyLabel="Confirmando…" onClick={() => void markWon()}>
            Sí, confirmar pedido
          </ActionButton>
        </div>
      </Dialog>
    </>
  );
}
