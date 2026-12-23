"use client";

import { useState } from "react";
import { ActionButton } from "@/components/ui/action-button";
import {
  confirmedDeliveryTime,
  DELIVERY_TIME_MAX_CHARS,
  DELIVERY_TIME_PICKS,
  needsDeliveryReconfirm,
} from "@/lib/delivery-time";
import type { WorkspaceQuoteLine } from "@/lib/types";

export function DeliveryTimeControl({
  line,
  editable,
  busy,
  onSave,
}: {
  line: WorkspaceQuoteLine;
  editable: boolean;
  busy: boolean;
  onSave: (value: string | null) => void;
}) {
  const saved = line.delivery_time?.text ?? "";
  const [open, setOpen] = useState(!saved && line.flags.includes("ZERO_STOCK"));
  const [value, setValue] = useState(saved);
  const text = value.trim();

  if (!editable && !saved) return null;
  return (
    <div
      className="mt-1 space-y-1 text-xs md:w-48 md:text-[10px]"
      data-testid={`delivery-time-${line.line_number}`}
      onClick={(event) => event.stopPropagation()}
    >
      {confirmedDeliveryTime(line) ? <div className="text-emerald-700">Entrega: {saved}</div> : null}
      {needsDeliveryReconfirm(line) ? (
        <div className="rounded bg-amber-100 px-1 py-0.5 text-amber-950">
          Entrega por reconfirmar: {saved}
          {editable ? (
            <button className="ml-1 underline" disabled={busy} onClick={() => onSave(saved)}>
              Reconfirmar entrega
            </button>
          ) : null}
        </div>
      ) : null}
      {editable && !open ? (
        <div className="flex gap-2">
          <button className="underline" onClick={() => setOpen(true)}>
            {saved ? "Cambiar entrega" : "Agregar tiempo de entrega"}
          </button>
          {saved ? (
            <button className="underline" disabled={busy} onClick={() => onSave(null)}>
              Quitar entrega
            </button>
          ) : null}
        </div>
      ) : null}
      {editable && open ? (
        <>
          <input
            className="w-full rounded border border-slate-300 px-2 py-2 text-base md:px-1 md:py-1 md:text-xs"
            aria-label={`Tiempo de entrega línea ${line.line_number}`}
            placeholder="Escribe el tiempo de entrega"
            maxLength={DELIVERY_TIME_MAX_CHARS}
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
          <div className="flex flex-col items-start gap-0.5">
            {DELIVERY_TIME_PICKS.map((pick) => (
              <button key={pick} className="text-left text-copper-700 underline" onClick={() => setValue(pick)}>
                {pick}
              </button>
            ))}
          </div>
          <ActionButton
            variant="secondary"
            className="px-2 py-1 text-xs"
            disabled={busy || !text}
            onClick={() => onSave(text)}
          >
            Guardar entrega
          </ActionButton>
        </>
      ) : null}
    </div>
  );
}
