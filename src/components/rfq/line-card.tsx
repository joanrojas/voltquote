"use client";

import type { ReactNode } from "react";
import type { WorkspaceQuoteLine } from "@/lib/types";
import {
  LineAvailability,
  LineDiscount,
  LineMargin,
  LineMatch,
  LinePrice,
  LineQuantity,
  LineReasons,
  LineRequested,
  LineStateActions,
  LineStatus,
  LineTotal,
  LineUnit,
  lineReasons,
  type LineContext,
} from "./line-parts";
import { lineElementId } from "./workbench-utils";

function Field({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={`min-w-0 ${wide ? "col-span-2" : ""}`}>
      <p className="mb-1 text-xs font-medium text-slate-500">{label}</p>
      {children}
    </div>
  );
}

/** One quote line on a phone. Same pieces and handlers as a row of the desktop table. */
export function LineCard({
  line,
  ctx,
  active,
  repAdded,
}: {
  line: WorkspaceQuoteLine;
  ctx: LineContext;
  active: boolean;
  repAdded: boolean;
}) {
  return (
    <li
      id={lineElementId(line.id)}
      className={`min-w-0 space-y-3 break-words rounded-xl border bg-white p-3 text-sm ${
        active ? "border-copper-500" : "border-slate-200"
      }`}
      data-testid={`line-card-${line.line_number}`}
      onClick={() => ctx.onSelect(line.id)}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <LineStatus line={line} />
        </div>
        <div className="text-right text-base">
          <p className="text-xs font-medium text-slate-500">Total</p>
          <LineTotal line={line} ctx={ctx} />
        </div>
      </div>
      {lineReasons(line).length > 0 ? (
        <div data-testid={`line-reasons-${line.line_number}`}>
          <LineReasons line={line} ctx={ctx} />
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Solicitado" wide>
          <LineRequested line={line} ctx={ctx} repAdded={repAdded} />
        </Field>
        <Field label="SKU / Marca" wide>
          <LineMatch line={line} ctx={ctx} />
        </Field>
        <Field label="Cantidad">
          <LineQuantity line={line} ctx={ctx} />
        </Field>
        <Field label="Unidad">
          <LineUnit line={line} ctx={ctx} />
        </Field>
        <Field label="Precio">
          <LinePrice line={line} ctx={ctx} />
        </Field>
        <Field label="Descuento">
          <LineDiscount line={line} ctx={ctx} />
        </Field>
        <Field label="Existencia y entrega" wide>
          <LineAvailability line={line} ctx={ctx} />
        </Field>
        <Field label="Margen" wide>
          <LineMargin line={line} ctx={ctx} />
        </Field>
      </div>
      <LineStateActions line={line} ctx={ctx} />
    </li>
  );
}
