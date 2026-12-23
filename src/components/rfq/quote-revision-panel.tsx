"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useRef, useState } from "react";
import { ActionButton } from "@/components/ui/action-button";
import { Dialog } from "@/components/ui/dialog";
import { AlertBanner } from "@/components/ui/feedback";
import { MoneyCell } from "@/components/ui/money-cell";
import { api, newIdempotencyKey } from "@/lib/api-client";
import { isRevisable, quoteLabel } from "@/lib/quote-revision-view";
import type { ReviseQuoteResult, RfqWorkspaceResponse } from "@/lib/types";
import { QUOTE_STATUS_LABEL } from "./workbench-utils";

/** Opens a new revision of an approved or sent quote and lists the versions it replaced. */
export function QuoteRevisionPanel({ data }: { data: RfqWorkspaceResponse }) {
  const revisable = isRevisable(data.quote);
  const previous = data.revisions ?? [];
  if (!revisable && previous.length === 0) return null;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-panel" data-testid="quote-revisions">
      <h3 className="font-semibold text-ink-950">{revisable ? "¿El comprador pidió cambios?" : "Versiones anteriores"}</h3>
      {revisable ? <ReviseQuoteAction data={data} /> : null}
      {previous.length > 0 ? (
        <ul className="mt-3 space-y-2 text-sm">
          {[...previous].reverse().map((entry) => (
            <li key={entry.revision} className="rounded-lg border px-3 py-2">
              <Link
                className="font-mono text-xs text-copper-700 underline"
                href={`/rfqs/${data.rfq.id}/revisions/${entry.revision}`}
              >
                Ver {entry.label}
              </Link>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                <span>Reemplazada; estaba {(QUOTE_STATUS_LABEL[entry.status] ?? entry.status).toLowerCase()}</span>
                <MoneyCell amount={entry.grand_total} currency={entry.currency} />
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function ReviseQuoteAction({ data }: { data: RfqWorkspaceResponse }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const rfqId = data.rfq.id;
  const [open, setOpen] = useState(false);
  const [dropped, setDropped] = useState<number[]>([]);
  const key = useRef<string | null>(null);
  const label = quoteLabel(data.quote.folio, data.revision);
  const nextLabel = quoteLabel(data.quote.folio, (data.revision ?? 1) + 1);

  const goToDraft = useCallback(async () => {
    setOpen(false);
    router.push(`/rfqs/${rfqId}`);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] }),
      queryClient.invalidateQueries({ queryKey: ["rfqs"] }),
    ]);
  }, [queryClient, rfqId, router]);

  const revise = useMutation({
    mutationFn: () => {
      key.current ??= newIdempotencyKey();
      return api<ReviseQuoteResult>(`/api/rfqs/${rfqId}/revisions`, {
        method: "POST",
        headers: { "Idempotency-Key": key.current },
        body: JSON.stringify({ expected_quote_version: data.quote.version }),
      });
    },
    onSuccess: async (result) => {
      if (result.dropped_discount_line_numbers.length > 0) setDropped(result.dropped_discount_line_numbers);
      else await goToDraft();
    },
    onError: async (error: Error & { status?: number }) => {
      if (error.status === 409) await queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] });
    },
  });

  const close = useCallback(() => {
    if (revise.isSuccess) void goToDraft();
    else setOpen(false);
  }, [goToDraft, revise.isSuccess]);

  return (
    <div onKeyDown={(event) => event.stopPropagation()}>
      <p className="mt-1 text-sm text-slate-600">
        Abre una nueva versión editable. {label} se conserva tal como se aprobó.
      </p>
      <ActionButton
        variant="secondary"
        className="mt-3"
        aria-haspopup="dialog"
        onClick={() => {
          revise.reset();
          key.current = null;
          setDropped([]);
          setOpen(true);
        }}
      >
        Revisar cotización
      </ActionButton>
      <Dialog
        open={open}
        title={`Abrir ${nextLabel}`}
        description={`${nextLabel} reemplaza a ${label}. La versión anterior queda solo para consulta.`}
        onClose={close}
        closeDisabled={revise.isPending}
      >
        {dropped.length > 0 ? (
          <div className="space-y-3">
            <AlertBanner>
              {`${nextLabel} está lista. Se quitó el descuento negociado de ${dropped.length === 1 ? "la partida" : "las partidas"} ${dropped.join(", ")}: supera el máximo que puedes dar hoy o el SKU ya no tiene precio.`}
            </AlertBanner>
            <ActionButton className="w-full" onClick={() => void goToDraft()}>
              Abrir borrador
            </ActionButton>
          </div>
        ) : (
          <>
            <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
              <li>Se recalculan todas las partidas con los precios de hoy. El total puede cambiar.</li>
              <li>Tendrás que confirmar de nuevo precios, cobre, conversiones y avisos, y volver a aprobarla.</li>
              <li>{label} ya no se podrá enviar, ganar ni exportar. Avisa al comprador que espere la nueva versión.</li>
            </ul>
            <div className="mt-4 space-y-3">
              {revise.error ? (
                <AlertBanner>{(revise.error as Error).message || "No se pudo abrir la revisión. Reintenta."}</AlertBanner>
              ) : null}
              <ActionButton
                className="w-full"
                busy={revise.isPending}
                busyLabel="Recalculando precios…"
                onClick={() => revise.mutate()}
              >
                Abrir nueva versión
              </ActionButton>
            </div>
          </>
        )}
      </Dialog>
    </div>
  );
}
