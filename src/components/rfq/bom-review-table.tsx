"use client";

import { Fragment } from "react";
import { DeliveryTimeControl } from "@/components/rfq/delivery-time-control";
import { ActionButton } from "@/components/ui/action-button";
import { EmptyState } from "@/components/ui/feedback";
import { MoneyCell } from "@/components/ui/money-cell";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { deliveryTimeCoversZeroStock } from "@/lib/delivery-time";
import {
  lineAttentionReasons,
  lineStatusLabel,
  needsReadingReview,
  pendingReviewFlags,
  requiresNomDisclaimer,
} from "@/lib/exception-review";
import { copperTtlLabel, formatConfidence, formatPct } from "@/lib/money";
import { isRepAddedLine } from "@/lib/quote-revision-view";
import type { RfqWorkspaceResponse, WorkspaceQuoteLine } from "@/lib/types";

type Lane = "EXCEPTION" | "ALL" | "RED" | "YELLOW" | "GREEN" | "POR_COTIZAR" | "DISCARDED";

function trafficTone(light: WorkspaceQuoteLine["traffic_light"]) {
  if (light === "GREEN") return "green" as const;
  if (light === "YELLOW") return "yellow" as const;
  return "red" as const;
}

export function BomReviewTable({
  data,
  lane,
  visible,
  exceptionCount,
  greenCount,
  showGreens,
  activeId,
  busyLine,
  pin,
  reason,
  sandboxMode,
  sourceOpen,
  onToggleSource,
  onLane,
  onToggleGreens,
  onSelect,
  onOpenMatch,
  onPatch,
  onPin,
  onReason,
}: {
  data: RfqWorkspaceResponse;
  lane: Lane;
  visible: WorkspaceQuoteLine[];
  exceptionCount: number;
  greenCount: number;
  showGreens: boolean;
  activeId: string | null;
  busyLine: string | null;
  pin: string;
  reason: string;
  sandboxMode: boolean;
  sourceOpen: boolean;
  onToggleSource: () => void;
  onLane: (lane: Lane) => void;
  onToggleGreens: () => void;
  onSelect: (lineId: string) => void;
  onOpenMatch: (lineId: string) => void;
  onPatch: (payload: Record<string, unknown> & { lineId: string }) => void;
  onPin: (value: string) => void;
  onReason: (value: string) => void;
}) {
  const draft = data.quote.status === "DRAFT";
  const lines = data.quote_lines;
  const repAdded = new Set(data.rfq_lines.filter(isRepAddedLine).map((line) => line.id));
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
  const discardedCount = lines.filter((line) => line.status_override === "DISCARDED").length;
  if (discardedCount > 0 || lane === "DISCARDED") lanes.push(["DISCARDED", `Descartadas (${discardedCount})`]);

  return (
    <section className="min-w-0 flex-1 overflow-auto bg-steel-50" data-testid="bom-review">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-3 py-2">
        <ActionButton variant="secondary" className="px-2 py-1 text-xs" onClick={onToggleSource}>
          {sourceOpen ? "Ocultar fuente" : "Ver fuente"}
        </ActionButton>
        {lanes.map(([key, label]) => (
          <ActionButton
            key={key}
            variant={lane === key ? "primary" : "secondary"}
            className="px-2 py-1 text-xs"
            onClick={() => onLane(key)}
          >
            {label}
          </ActionButton>
        ))}
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-[980px] w-full text-left text-xs" data-testid="bom-review-table">
          <thead className="sticky top-0 bg-slate-100 text-[11px] uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-2 py-2">#</th>
              <th className="px-2 py-2">Solicitado</th>
              <th className="px-2 py-2">SKU / Marca</th>
              <th className="px-2 py-2">Cant.</th>
              <th className="px-2 py-2">UoM</th>
              <th className="px-2 py-2">Stock</th>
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
                  <EmptyState
                    title={
                      lane === "EXCEPTION"
                        ? "No hay excepciones. Las líneas verdes están listas."
                        : "No hay líneas en este filtro."
                    }
                    detail={
                      lane === "EXCEPTION"
                        ? "Aprueba las líneas verdes o cambia a Todas para revisar el BOM completo."
                        : "Cambia de filtro para revisar otras partidas del BOM."
                    }
                  />
                </td>
              </tr>
            ) : null}
            {visible.map((line) => {
              const discarded = line.status_override === "DISCARDED";
              const pending = discarded || line.status_override === "POR_COTIZAR";
              const reasons = pending ? [] : lineAttentionReasons(line);
              const needsReview = !pending && pendingReviewFlags(line).length > 0;
              return (
                <Fragment key={line.id}>
                <tr
                  className={`cursor-pointer border-t border-slate-200 ${
                    activeId === line.id ? "bg-amber-50" : "bg-white"
                  }`}
                  onClick={() => onSelect(line.id)}
                >
                  <td className="px-2 py-2 align-top">
                    <div className="flex items-center gap-1">
                      <StatusBadge tone={trafficTone(line.traffic_light)}>{lineStatusLabel(line)}</StatusBadge>
                      <span className="vq-tabular">{line.line_number}</span>
                    </div>
                    <div className="mt-1 text-[10px] text-slate-500">{formatConfidence(line.match_confidence)}</div>
                  </td>
                  <td className="max-w-[220px] px-2 py-2 align-top">
                    <div>{line.raw_text}</div>
                    {repAdded.has(line.rfq_line_id) ? (
                      <div className="text-[10px] text-slate-500">Agregada por ventas</div>
                    ) : null}
                    <div className="vq-tabular text-slate-500">
                      {line.requested_qty} {line.requested_uom}
                    </div>
                    {needsReadingReview(line) ? (
                      <div className="mt-1 rounded bg-amber-100 px-1 py-0.5 text-[10px] text-amber-950">
                        {line.reading_note}
                        {draft ? (
                          <button
                            className="ml-1 underline"
                            onClick={(event) => {
                              event.stopPropagation();
                              onPatch({ lineId: line.id, confirm_reading: true });
                            }}
                          >
                            Confirmar lectura: {line.requested_qty} {line.requested_uom}
                          </button>
                        ) : null}
                      </div>
                    ) : line.reading_note ? (
                      <div className="mt-1 text-[10px] text-emerald-700">Lectura confirmada</div>
                    ) : null}
                    {line.review_confirmation && !pending && !needsReview ? (
                      <div className="mt-1 text-[10px] text-emerald-700">Línea revisada y confirmada</div>
                    ) : null}
                  </td>
                  <td className="px-2 py-2 align-top">
                    <button
                      className="text-left font-medium text-copper-700 underline"
                      onClick={(event) => {
                        event.stopPropagation();
                        onOpenMatch(line.id);
                      }}
                    >
                      {line.sku ? `${line.sku.erp_code} · ${line.sku.canonical_brand}` : "Sin match"}
                    </button>
                    <div className="text-slate-500">{line.sku?.raw_description}</div>
                    {line.sku?.busbar_family || line.sku?.mount ? (
                      <div className="mt-1 text-[10px] text-slate-600">
                        Serie {line.sku.busbar_family ?? "—"} · Montaje {line.sku.mount ?? "—"}
                      </div>
                    ) : null}
                    {requiresNomDisclaimer(line) ? (
                      <div className="mt-1 rounded bg-amber-100 px-1 py-0.5 text-[10px] text-amber-950">
                        {line.match_type === "MANUAL" ? "Cambio de marca" : "Equivalente"} — no garantiza NOM-001-SEDE /
                        UVIE
                        {line.equivalence_type === "FUNCTIONAL_CHECK_MOUNT" ? " · Verificar montaje físico / busbar" : ""}
                        {!line.equivalent_confirmed_by_user_id ? (
                          <button
                            className="ml-1 underline"
                            onClick={(event) => {
                              event.stopPropagation();
                              onPatch({ lineId: line.id, confirm_equivalent_nom_disclaimer: true });
                            }}
                          >
                            Confirmar aviso NOM
                          </button>
                        ) : (
                          <span className="ml-1 text-emerald-700">Aviso NOM confirmado</span>
                        )}
                      </div>
                    ) : null}
                    {line.mount_warning ? (
                      <div className="mt-1 rounded bg-rose-100 px-1 py-0.5 text-[10px] font-medium text-rose-800">
                        {line.mount_warning}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-2 py-2 align-top" onClick={(event) => event.stopPropagation()}>
                    {pending ? (
                      <span>—</span>
                    ) : (
                      <input
                        className="vq-tabular w-16 rounded border border-slate-300 px-1 py-1"
                        type="number"
                        min={0.01}
                        step="any"
                        defaultValue={line.requested_qty}
                        disabled={!draft}
                        aria-label={`Cantidad línea ${line.line_number}`}
                        onBlur={(event) => {
                          const next = Number(event.target.value);
                          if (Number.isFinite(next) && next > 0 && next !== line.requested_qty) {
                            onPatch({ lineId: line.id, requested_qty: next });
                          }
                        }}
                      />
                    )}
                    {!pending ? (
                      <div className="mt-1 text-[10px] text-slate-500">
                        Cotizado: {line.quoted_qty} {line.quoted_uom}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-2 py-2 align-top" onClick={(event) => event.stopPropagation()}>
                    {pending ? (
                      <span>—</span>
                    ) : (
                      <select
                        className="rounded border border-slate-300 px-1 py-1"
                        value={line.requested_uom}
                        disabled={!draft}
                        aria-label={`UoM línea ${line.line_number}`}
                        onChange={(event) => onPatch({ lineId: line.id, requested_uom: event.target.value })}
                      >
                        {(line.allowed_uoms?.length ? line.allowed_uoms : [line.requested_uom, line.quoted_uom]).map(
                          (uom) => (
                            <option key={uom} value={uom}>
                              {uom}
                            </option>
                          ),
                        )}
                      </select>
                    )}
                    {line.flags.includes("UOM_ERROR") || line.uom_error ? (
                      <div className="mt-1 rounded bg-rose-100 px-1 py-0.5 text-[10px] font-medium text-rose-800">
                        {line.uom_error ?? "UoM incompatible — no se puede cotizar esta partida"}
                      </div>
                    ) : null}
                    {line.flags.includes("UOM_CONVERTED") ? (
                      <div className="mt-1 rounded bg-sky-50 px-1 py-0.5 text-[10px] text-sky-900">
                        {line.conversion_formula}
                        {!line.uom_confirmed_by_user_id ? (
                          <button
                            className="ml-1 underline"
                            onClick={() => onPatch({ lineId: line.id, confirm_uom: true })}
                          >
                            Confirmar UoM
                          </button>
                        ) : (
                          <span className="ml-1 text-emerald-700">UoM confirmada</span>
                        )}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-2 py-2 align-top">
                    <div className="vq-tabular">
                      {line.stock_by_branch
                        .map((branch) => `${branch.branch_code.replace("SUC_", "").replace("CEDIS_", "")}: ${branch.qty_available}`)
                        .join(" | ") || "—"}
                    </div>
                    {line.flags.includes("ZERO_STOCK") || line.qty_available_total <= 0 ? (
                      <div className="mt-1 rounded bg-rose-100 px-1 py-0.5 text-[10px] font-medium text-rose-800">
                        {deliveryTimeCoversZeroStock(line)
                          ? "Sin existencia"
                          : "Sin existencia — indica el tiempo de entrega"}
                      </div>
                    ) : line.qty_available_total < line.quoted_qty ? (
                      <div className="mt-1 rounded bg-amber-100 px-1 py-0.5 text-[10px] text-amber-950">
                        Stock insuficiente: pedido {line.quoted_qty} / disponible {line.qty_available_total}
                      </div>
                    ) : null}
                    {!pending && line.matched_sku_id ? (
                      <DeliveryTimeControl
                        key={[
                          line.matched_sku_id,
                          line.requested_qty,
                          line.requested_uom,
                          line.delivery_time?.text,
                          line.delivery_time?.confirmation?.confirmed_at,
                        ].join(":")}
                        line={line}
                        editable={draft}
                        busy={busyLine === line.id}
                        onSave={(value) => onPatch({ lineId: line.id, delivery_time: value })}
                      />
                    ) : null}
                  </td>
                  <td className="px-2 py-2 text-right align-top">
                    {busyLine === line.id ? (
                      <Skeleton className="h-8" />
                    ) : pending ? (
                      <span>—</span>
                    ) : (
                      <>
                        <MoneyCell amount={line.unit_net_price} currency={data.quote.currency} />
                        {line.is_copper_indexed ? (
                          <div
                            className={`mt-1 rounded px-1 py-0.5 text-[10px] ${
                              line.flags.includes("STALE_COPPER") ? "bg-amber-100" : "bg-emerald-50"
                            }`}
                          >
                            {copperTtlLabel(line.copper_age_hours, data.distributor.copper_ttl_hours)}
                            {line.flags.includes("STALE_COPPER") && !line.copper_price_confirmed_at ? (
                              <button
                                className="ml-1 underline"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  onPatch({ lineId: line.id, confirm_stale_copper: true });
                                }}
                              >
                                Confirmar precio vigente
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </>
                    )}
                  </td>
                  <td className="px-2 py-2 text-right align-top" onClick={(event) => event.stopPropagation()}>
                    {pending ? (
                      <span>—</span>
                    ) : (
                      <>
                        <label className="flex items-center justify-end gap-1">
                          <span className="sr-only">Desc. línea {line.line_number}</span>
                          <input
                            className="vq-tabular w-12 rounded border border-slate-300 px-1 py-1"
                            type="number"
                            min={0}
                            max={data.max_discount_pct ?? undefined}
                            step="0.1"
                            defaultValue={line.discount_pct}
                            disabled={!draft}
                            onBlur={(event) => {
                              const next = Number(event.target.value);
                              if (Number.isFinite(next) && next !== line.discount_pct) {
                                onPatch({ lineId: line.id, discount_pct: next });
                              }
                            }}
                          />
                          <span>%</span>
                        </label>
                        <div className="text-[10px] text-slate-500">Contrato: {line.discount_ceiling_pct}%</div>
                        {data.max_discount_pct != null ? (
                          <div
                            className="text-[10px] text-slate-500"
                            title="Máximo que acepta el sistema. Bajo el piso de margen se pide PIN de supervisor."
                          >
                            Máximo permitido: {data.max_discount_pct}%
                          </div>
                        ) : null}
                      </>
                    )}
                  </td>
                  <td className="px-2 py-2 text-right align-top">
                    <StatusBadge
                      tone={line.flags.includes("BELOW_MARGIN_FLOOR") ? "red" : trafficTone(line.traffic_light)}
                    >
                      {formatPct(line.line_margin_pct)}
                    </StatusBadge>
                    {line.flags.includes("BELOW_MARGIN_FLOOR") ? (
                      <div className="mt-1 text-[10px]" onClick={(event) => event.stopPropagation()}>
                        Bajo piso mínimo ({line.min_margin_pct}%)
                        {line.margin_approved_by_user_id ? (
                          <span className="ml-1 text-emerald-700">Override autorizado</span>
                        ) : (
                          <div className="mt-1 space-y-1">
                            <select
                              className="w-full rounded border border-slate-300 px-1 py-1"
                              value={reason}
                              onChange={(event) => onReason(event.target.value)}
                            >
                              <option value="COMPETITOR_MATCH">Igualar competencia</option>
                              <option value="STRATEGIC_ACCOUNT">Cuenta estratégica</option>
                              <option value="VOLUME_BUNDLE">Paquete por volumen</option>
                              <option value="CLEARANCE">Salida de inventario</option>
                            </select>
                            <input
                              className="w-full rounded border border-slate-300 px-1 py-1"
                              placeholder="PIN supervisor"
                              type="password"
                              autoComplete="off"
                              value={pin}
                              onChange={(event) => onPin(event.target.value)}
                            />
                            {sandboxMode ? (
                              <div className="text-[10px] text-slate-500">
                                Entorno sandbox: usa el PIN de supervisor configurado
                              </div>
                            ) : null}
                            <ActionButton
                              variant="ghost"
                              className="px-0 py-0 text-[11px]"
                              onClick={() => {
                                onPatch({
                                  lineId: line.id,
                                  margin_override: { reason_code: reason, supervisor_pin: pin },
                                });
                                onPin("");
                              }}
                            >
                              Autorizar margen
                            </ActionButton>
                          </div>
                        )}
                      </div>
                    ) : null}
                    {draft && line.traffic_light === "RED" && !pending ? (
                      <button
                        className="mt-1 block underline"
                        onClick={(event) => {
                          event.stopPropagation();
                          onPatch({ lineId: line.id, status_override: "POR_COTIZAR" });
                        }}
                      >
                        Marcar Por Cotizar
                      </button>
                    ) : null}
                    {draft && pending ? (
                      <button
                        className="mt-1 block underline"
                        onClick={(event) => {
                          event.stopPropagation();
                          onPatch({ lineId: line.id, status_override: "ACTIVE" });
                        }}
                      >
                        Restaurar línea
                      </button>
                    ) : null}
                    {draft && !discarded ? (
                      <button
                        className="mt-1 block text-slate-600 underline"
                        onClick={(event) => {
                          event.stopPropagation();
                          onPatch({ lineId: line.id, discard_line: true });
                        }}
                      >
                        Descartar línea
                      </button>
                    ) : null}
                  </td>
                  <td className="px-2 py-2 text-right align-top">
                    {pending ? <span>—</span> : <MoneyCell amount={line.line_total} currency={data.quote.currency} />}
                  </td>
                </tr>
                {reasons.length > 0 ? (
                  <tr
                    className={`cursor-pointer ${activeId === line.id ? "bg-amber-50" : "bg-white"}`}
                    data-testid={`line-reasons-${line.line_number}`}
                    onClick={() => onSelect(line.id)}
                  >
                    <td className="px-2 pb-2" colSpan={10}>
                      <div
                        className={`flex flex-wrap items-center gap-2 rounded px-2 py-1 ${
                          line.traffic_light === "RED" ? "bg-rose-50 text-rose-900" : "bg-amber-50 text-amber-950"
                        }`}
                      >
                        <ul className="min-w-0 flex-1 space-y-0.5">
                          {reasons.map((item) => (
                            <li key={item.code}>
                              <span className="font-medium">{item.reason}</span> {item.action}
                            </li>
                          ))}
                        </ul>
                        {draft && needsReview ? (
                          <ActionButton
                            variant="secondary"
                            className="px-2 py-1 text-xs"
                            disabled={busyLine === line.id}
                            onClick={(event) => {
                              event.stopPropagation();
                              onPatch({ lineId: line.id, confirm_review: true });
                            }}
                          >
                            Confirmar línea: {line.sku?.erp_code}, {line.requested_qty} {line.requested_uom}
                          </ActionButton>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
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
