"use client";

import { Fragment } from "react";
import { ActionButton } from "@/components/ui/action-button";
import { EmptyState } from "@/components/ui/feedback";
import { isRepAddedLine } from "@/lib/quote-revision-view";
import type { WorkspaceQuoteLine } from "@/lib/types";
import { usePhoneLayout } from "@/lib/use-phone-layout";
import { LineCard } from "./line-card";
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

export type Lane = "EXCEPTION" | "ALL" | "RED" | "YELLOW" | "GREEN" | "POR_COTIZAR" | "NOT_CARRIED" | "DISCARDED";

function stopRowClick(event: { stopPropagation: () => void }) {
  event.stopPropagation();
}

export function BomReviewTable({
  lane,
  visible,
  exceptionCount,
  greenCount,
  showGreens,
  activeId,
  sourceOpen,
  onToggleSource,
  onLane,
  onToggleGreens,
  ...ctx
}: LineContext & {
  lane: Lane;
  visible: WorkspaceQuoteLine[];
  exceptionCount: number;
  greenCount: number;
  showGreens: boolean;
  activeId: string | null;
  sourceOpen: boolean;
  onToggleSource: () => void;
  onLane: (lane: Lane) => void;
  onToggleGreens: () => void;
}) {
  const phone = usePhoneLayout();
  const lines = ctx.data.quote_lines;
  const repAdded = new Set(ctx.data.rfq_lines.filter(isRepAddedLine).map((line) => line.id));
  const lanes: Array<[Lane, string]> = [
    ["EXCEPTION", `Excepciones (${exceptionCount})`],
    ["ALL", `Todas (${lines.filter((line) => line.status_override !== "DISCARDED").length})`],
    ["RED", `Rojas (${lines.filter((line) => line.traffic_light === "RED" && line.status_override === "ACTIVE").length})`],
    [
      "YELLOW",
      `Amarillas (${lines.filter((line) => line.traffic_light === "YELLOW" && line.status_override === "ACTIVE").length})`,
    ],
    [
      "GREEN",
      `Verdes (${lines.filter((line) => line.traffic_light === "GREEN" && line.status_override === "ACTIVE").length})`,
    ],
    ["POR_COTIZAR", `Por Cotizar (${lines.filter((line) => line.status_override === "POR_COTIZAR").length})`],
  ];
  const notCarriedCount = lines.filter((line) => line.status_override === "NOT_CARRIED").length;
  if (notCarriedCount > 0 || lane === "NOT_CARRIED") lanes.push(["NOT_CARRIED", `No manejamos (${notCarriedCount})`]);
  const discardedCount = lines.filter((line) => line.status_override === "DISCARDED").length;
  if (discardedCount > 0 || lane === "DISCARDED") lanes.push(["DISCARDED", `Descartadas (${discardedCount})`]);

  const empty = (
    <EmptyState
      title={
        lane === "EXCEPTION"
          ? "No hay excepciones. Las líneas verdes están listas."
          : "No hay líneas en este filtro."
      }
      detail={
        lane === "EXCEPTION"
          ? "Al aprobar la cotización se aceptan. Cambia a Todas para revisar la lista completa."
          : "Cambia de filtro para revisar otras partidas."
      }
    />
  );

  return (
    <section className="min-w-0 flex-1 bg-steel-50 lg:overflow-auto" data-testid="bom-review">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-3 py-2">
        <ActionButton variant="secondary" className="px-2 py-1 text-xs" onClick={onToggleSource}>
          {sourceOpen ? "Ocultar lista original" : "Ver lista original"}
        </ActionButton>
        {lanes.map(([key, label]) => (
          <ActionButton
            key={key}
            variant={lane === key ? "selected" : "secondary"}
            aria-pressed={lane === key}
            className="px-2 py-1 text-xs"
            onClick={() => onLane(key)}
          >
            {label}
          </ActionButton>
        ))}
      </div>
      {phone ? (
        <div className="p-3" data-testid="bom-review-cards">
          {visible.length === 0 ? empty : null}
          <ul className="space-y-3">
            {visible.map((line) => (
              <LineCard
                key={line.id}
                line={line}
                ctx={ctx}
                active={activeId === line.id}
                repAdded={repAdded.has(line.rfq_line_id)}
              />
            ))}
          </ul>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-[980px] w-full text-left text-xs" data-testid="bom-review-table">
            <thead className="sticky top-0 bg-slate-100 text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-2 py-2">#</th>
                <th className="px-2 py-2">Solicitado</th>
                <th className="px-2 py-2">SKU / Marca</th>
                <th className="px-2 py-2">Cant.</th>
                <th className="px-2 py-2">Unidad</th>
                <th className="px-2 py-2">Existencia</th>
                <th className="px-2 py-2 text-right">Precio</th>
                <th className="px-2 py-2 text-right">Desc.</th>
                <th className="px-2 py-2 text-right">Margen</th>
                <th className="px-2 py-2 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 ? (
                <tr>
                  <td className="px-3 py-4" colSpan={10}>
                    {empty}
                  </td>
                </tr>
              ) : null}
              {visible.map((line) => {
                const rowTone = activeId === line.id ? "bg-amber-50" : "bg-white";
                return (
                  <Fragment key={line.id}>
                    <tr
                      id={lineElementId(line.id)}
                      className={`cursor-pointer border-t border-slate-200 ${rowTone}`}
                      onClick={() => ctx.onSelect(line.id)}
                    >
                      <td className="px-2 py-2 align-top">
                        <LineStatus line={line} />
                      </td>
                      <td className="max-w-[220px] px-2 py-2 align-top">
                        <LineRequested line={line} ctx={ctx} repAdded={repAdded.has(line.rfq_line_id)} />
                      </td>
                      <td className="px-2 py-2 align-top">
                        <LineMatch line={line} ctx={ctx} />
                      </td>
                      <td className="px-2 py-2 align-top" onClick={stopRowClick}>
                        <LineQuantity line={line} ctx={ctx} />
                      </td>
                      <td className="px-2 py-2 align-top" onClick={stopRowClick}>
                        <LineUnit line={line} ctx={ctx} />
                      </td>
                      <td className="px-2 py-2 align-top">
                        <LineAvailability line={line} ctx={ctx} />
                      </td>
                      <td className="px-2 py-2 text-right align-top">
                        <LinePrice line={line} ctx={ctx} />
                      </td>
                      <td className="px-2 py-2 text-right align-top" onClick={stopRowClick}>
                        <LineDiscount line={line} ctx={ctx} />
                      </td>
                      <td className="px-2 py-2 text-right align-top">
                        <LineMargin line={line} ctx={ctx} />
                        <LineStateActions line={line} ctx={ctx} />
                      </td>
                      <td className="px-2 py-2 text-right align-top">
                        <LineTotal line={line} ctx={ctx} />
                      </td>
                    </tr>
                    {lineReasons(line).length > 0 ? (
                      <tr
                        className={`cursor-pointer ${rowTone}`}
                        data-testid={`line-reasons-${line.line_number}`}
                        onClick={() => ctx.onSelect(line.id)}
                      >
                        <td className="px-2 pb-2" colSpan={10}>
                          <LineReasons line={line} ctx={ctx} />
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {lane === "EXCEPTION" && greenCount > 0 ? (
        <div className="border-t border-slate-200 bg-white px-3 py-2">
          <button className="text-sm text-copper-700 underline" aria-expanded={showGreens} onClick={onToggleGreens}>
            {showGreens
              ? "Ocultar líneas verdes listas"
              : greenCount === 1
                ? "Ver 1 línea verde lista"
                : `Ver ${greenCount} líneas verdes listas`}
          </button>
        </div>
      ) : null}
    </section>
  );
}
