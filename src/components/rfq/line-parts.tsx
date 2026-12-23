"use client";

import { DeliveryTimeControl } from "@/components/rfq/delivery-time-control";
import { ActionButton } from "@/components/ui/action-button";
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
import { isNotCarriedLine, NOT_IN_CATALOG_LABEL, UNREAD_LINE_LABEL } from "@/lib/not-carried";
import { copperTtlLabel, formatPct } from "@/lib/money";
import { plainSpanish } from "@/lib/plain-copy";
import type { RfqWorkspaceResponse, WorkspaceQuoteLine } from "@/lib/types";

/**
 * The pieces of one quote line. The desktop table and the phone cards arrange the same pieces,
 * so a rule or a warning exists once. Phone sizes come first; `md:` restores the dense table.
 */
export interface LineContext {
  data: RfqWorkspaceResponse;
  busyLine: string | null;
  pin: string;
  reason: string;
  sandboxMode: boolean;
  onSelect: (lineId: string) => void;
  onOpenMatch: (lineId: string) => void;
  onPatch: (payload: Record<string, unknown> & { lineId: string }) => void;
  onPin: (value: string) => void;
  onReason: (value: string) => void;
}

interface LinePartProps {
  line: WorkspaceQuoteLine;
  ctx: LineContext;
}

const NOTE = "mt-1 rounded px-2 py-1 text-xs md:px-1 md:py-0.5 md:text-[10px]";
const HINT = "text-xs text-slate-500 md:text-[10px]";
const FIELD = "rounded border border-slate-300 px-2 py-2 text-base md:px-1 md:py-1 md:text-xs";

function trafficTone(light: WorkspaceQuoteLine["traffic_light"]) {
  if (light === "GREEN") return "green" as const;
  if (light === "YELLOW") return "yellow" as const;
  return "red" as const;
}

function isDraft(ctx: LineContext): boolean {
  return ctx.data.quote.status === "DRAFT";
}

/** Discarded and "Por cotizar" lines have no price to show or edit. */
function isUnquoted(line: WorkspaceQuoteLine): boolean {
  return line.status_override === "DISCARDED" || line.status_override === "POR_COTIZAR" || isNotCarriedLine(line);
}

export function lineReasons(line: WorkspaceQuoteLine) {
  return isUnquoted(line) ? [] : lineAttentionReasons(line);
}

function needsReview(line: WorkspaceQuoteLine): boolean {
  return !isUnquoted(line) && pendingReviewFlags(line).length > 0;
}

export function LineStatus({ line }: { line: WorkspaceQuoteLine }) {
  return (
    <div className="flex items-center gap-1">
      <StatusBadge tone={trafficTone(line.traffic_light)}>{lineStatusLabel(line)}</StatusBadge>
      <span className="vq-tabular">{line.line_number}</span>
    </div>
  );
}

export function LineRequested({ line, ctx, repAdded }: LinePartProps & { repAdded: boolean }) {
  return (
    <>
      <div>{line.raw_text}</div>
      {repAdded ? <div className={HINT}>Agregada por ventas</div> : null}
      <div className="vq-tabular text-slate-500">
        {line.requested_qty} {line.requested_uom}
      </div>
      {needsReadingReview(line) ? (
        <div className={`${NOTE} bg-amber-100 text-amber-950`}>
          {line.reading_note}
          {isDraft(ctx) ? (
            <button
              className="ml-1 underline"
              onClick={(event) => {
                event.stopPropagation();
                ctx.onPatch({ lineId: line.id, confirm_reading: true });
              }}
            >
              Confirmar lectura: {line.requested_qty} {line.requested_uom}
            </button>
          ) : null}
        </div>
      ) : line.reading_note ? (
        <div className="mt-1 text-xs text-emerald-700 md:text-[10px]">Lectura confirmada</div>
      ) : null}
      {line.review_confirmation && !isUnquoted(line) && !needsReview(line) ? (
        <div className="mt-1 text-xs text-emerald-700 md:text-[10px]">Línea revisada y confirmada</div>
      ) : null}
    </>
  );
}

/** Why the matcher proposed this SKU. Null once a person picks one it did not suggest. */
export function matchReason(line: Pick<WorkspaceQuoteLine, "matched_sku_id" | "candidate_alternatives">): string | null {
  const match = line.candidate_alternatives.find((entry) => entry.erp_sku_id === line.matched_sku_id);
  return match?.reason ? plainSpanish(match.reason) : null;
}

export function LineMatch({ line, ctx }: LinePartProps) {
  return (
    <>
      <button
        className="text-left font-medium text-copper-700 underline"
        onClick={(event) => {
          event.stopPropagation();
          ctx.onOpenMatch(line.id);
        }}
      >
        {line.sku
          ? `${line.sku.erp_code} · ${line.sku.canonical_brand}`
          : line.unmatched_kind === "UNREAD"
            ? UNREAD_LINE_LABEL
            : NOT_IN_CATALOG_LABEL}
      </button>
      <div className="text-slate-500">{line.sku?.raw_description}</div>
      {matchReason(line) ? <div className={HINT}>{matchReason(line)}</div> : null}
      {line.sku?.busbar_family || line.sku?.mount ? (
        <div className="mt-1 text-xs text-slate-600 md:text-[10px]">
          Serie {line.sku.busbar_family ?? "—"} · Montaje {line.sku.mount ?? "—"}
        </div>
      ) : null}
      {requiresNomDisclaimer(line) ? (
        <div className={`${NOTE} bg-amber-100 text-amber-950`}>
          {line.match_type === "MANUAL" ? "Cambio de marca" : "Equivalente"} — no garantiza NOM-001-SEDE / UVIE
          {line.equivalence_type === "FUNCTIONAL_CHECK_MOUNT"
            ? " · Verificar montaje físico y barra colectora"
            : ""}
          {!line.equivalent_confirmed_by_user_id ? (
            <button
              className="ml-1 underline"
              onClick={(event) => {
                event.stopPropagation();
                ctx.onPatch({ lineId: line.id, confirm_equivalent_nom_disclaimer: true });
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
        <div className={`${NOTE} bg-rose-100 font-medium text-rose-800`}>{line.mount_warning}</div>
      ) : null}
    </>
  );
}

export function LineQuantity({ line, ctx }: LinePartProps) {
  if (isUnquoted(line)) return <span>—</span>;
  return (
    <>
      <input
        className={`vq-tabular w-full md:w-16 ${FIELD}`}
        type="number"
        min={0.01}
        step="any"
        defaultValue={line.requested_qty}
        disabled={!isDraft(ctx)}
        aria-label={`Cantidad línea ${line.line_number}`}
        onBlur={(event) => {
          const next = Number(event.target.value);
          if (Number.isFinite(next) && next > 0 && next !== line.requested_qty) {
            ctx.onPatch({ lineId: line.id, requested_qty: next });
          }
        }}
      />
      <div className={`mt-1 ${HINT}`}>
        Cotizado: {line.pack_display ?? `${line.quoted_qty} ${line.quoted_uom}`}
      </div>
    </>
  );
}

export function LineUnit({ line, ctx }: LinePartProps) {
  const options = line.allowed_uoms?.length ? line.allowed_uoms : [line.requested_uom, line.quoted_uom];
  return (
    <>
      {isUnquoted(line) ? (
        <span>—</span>
      ) : (
        <select
          className={`w-full bg-white md:w-auto ${FIELD}`}
          value={line.requested_uom}
          disabled={!isDraft(ctx)}
          aria-label={`Unidad línea ${line.line_number}`}
          onChange={(event) => ctx.onPatch({ lineId: line.id, requested_uom: event.target.value })}
        >
          {options.map((uom) => (
            <option key={uom} value={uom}>
              {uom}
            </option>
          ))}
        </select>
      )}
      {line.flags.includes("UOM_ERROR") || line.uom_error ? (
        <div className={`${NOTE} bg-rose-100 font-medium text-rose-800`}>
          {line.uom_error ? plainSpanish(line.uom_error) : "Unidad incompatible — no se puede cotizar esta partida"}
          {isDraft(ctx) && line.uom_error?.includes("piezas trae la caja") ? (
            <form
              className="mt-2 flex flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const raw = new FormData(event.currentTarget).get("pack_size");
                const size = Number(raw);
                if (Number.isInteger(size) && size > 0) {
                  ctx.onPatch({ lineId: line.id, pack_size: size });
                }
              }}
            >
              <label className="text-xs font-normal">
                Piezas por caja
                <input
                  className={`ml-1 w-20 ${FIELD}`}
                  name="pack_size"
                  type="number"
                  min={1}
                  step={1}
                  required
                  aria-label={`Piezas por caja línea ${line.line_number}`}
                />
              </label>
              <button className="underline" type="submit">
                Guardar tamaño
              </button>
            </form>
          ) : null}
        </div>
      ) : null}
      {line.flags.includes("UOM_CONVERTED") ? (
        <div className={`${NOTE} bg-sky-50 text-sky-900`}>
          {line.conversion_formula}
          {!line.uom_confirmed_by_user_id ? (
            <button
              className="ml-1 underline"
              onClick={() => ctx.onPatch({ lineId: line.id, confirm_uom: true })}
            >
              Confirmar unidad
            </button>
          ) : (
            <span className="ml-1 text-emerald-700">Unidad confirmada</span>
          )}
        </div>
      ) : null}
    </>
  );
}

export function LineAvailability({ line, ctx }: LinePartProps) {
  return (
    <>
      <div className="vq-tabular">
        {line.stock_by_branch
          .map((branch) => `${branch.branch_code.replace("SUC_", "").replace("CEDIS_", "")}: ${branch.qty_available}`)
          .join(" | ") || "—"}
      </div>
      {line.stock_stale ? (
        <div className={`${NOTE} bg-amber-100 text-amber-950`} data-testid="stale-stock-age">
          Existencia de hace {formatAgeHours(line.stock_age_hours)}. Vuelve a cargar el catálogo si ya cambió.
        </div>
      ) : null}
      {line.matched_sku_id && (line.flags.includes("ZERO_STOCK") || line.qty_available_total <= 0) ? (
        <div className={`${NOTE} bg-rose-100 font-medium text-rose-800`}>
          {deliveryTimeCoversZeroStock(line) ? "Sin existencia" : "Sin existencia — indica el tiempo de entrega"}
        </div>
      ) : line.matched_sku_id && line.qty_available_total < line.quoted_qty ? (
        <div className={`${NOTE} bg-amber-100 text-amber-950`}>
          Existencia insuficiente: pedido {line.quoted_qty} / disponible {line.qty_available_total}
        </div>
      ) : null}
      {!isUnquoted(line) && line.matched_sku_id ? (
        <DeliveryTimeControl
          key={[
            line.matched_sku_id,
            line.requested_qty,
            line.requested_uom,
            line.delivery_time?.text,
            line.delivery_time?.confirmation?.confirmed_at,
          ].join(":")}
          line={line}
          editable={isDraft(ctx)}
          busy={ctx.busyLine === line.id}
          onSave={(value) => ctx.onPatch({ lineId: line.id, delivery_time: value })}
        />
      ) : null}
    </>
  );
}

export function LinePrice({ line, ctx }: LinePartProps) {
  if (ctx.busyLine === line.id) return <Skeleton className="h-8" />;
  if (isUnquoted(line)) return <span>—</span>;
  return (
    <>
      <MoneyCell amount={line.unit_net_price} currency={ctx.data.quote.currency} />
      {line.price_stale ? (
        <div className={`${NOTE} bg-amber-100 text-amber-950`} data-testid="stale-price-age">
          Precio de hace {formatAgeHours(line.price_age_hours)}. Confirma que sigue vigente.
        </div>
      ) : null}
      {line.is_copper_indexed ? (
        <div className={`${NOTE} ${line.flags.includes("STALE_COPPER") ? "bg-amber-100" : "bg-emerald-50"}`}>
          {copperTtlLabel(line.copper_age_hours, ctx.data.distributor.copper_ttl_hours)}
          {line.flags.includes("STALE_COPPER") && !line.copper_price_confirmed_at ? (
            <button
              className="ml-1 underline"
              onClick={(event) => {
                event.stopPropagation();
                ctx.onPatch({ lineId: line.id, confirm_stale_copper: true });
              }}
            >
              Confirmar precio vigente
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

export function LineDiscount({ line, ctx }: LinePartProps) {
  if (isUnquoted(line)) return <span>—</span>;
  const max = ctx.data.max_discount_pct;
  return (
    <>
      <label className="flex items-center gap-1 md:justify-end">
        <span className="sr-only">Desc. línea {line.line_number}</span>
        <input
          className={`vq-tabular w-full md:w-12 ${FIELD}`}
          type="number"
          min={0}
          max={max ?? undefined}
          step="0.1"
          defaultValue={line.discount_pct}
          disabled={!isDraft(ctx)}
          onBlur={(event) => {
            const next = Number(event.target.value);
            if (Number.isFinite(next) && next !== line.discount_pct) {
              ctx.onPatch({ lineId: line.id, discount_pct: next });
            }
          }}
        />
        <span>%</span>
      </label>
      <div className={HINT}>Contrato: {line.discount_ceiling_pct}%</div>
      {max != null ? (
        <div className={HINT} title="Máximo que acepta el sistema. Bajo el piso de margen se pide PIN de supervisor.">
          Máximo permitido: {max}%
        </div>
      ) : null}
    </>
  );
}

export function LineMargin({ line, ctx }: LinePartProps) {
  const belowFloor = line.flags.includes("BELOW_MARGIN_FLOOR");
  return (
    <>
      <StatusBadge tone={belowFloor ? "red" : trafficTone(line.traffic_light)}>
        {formatPct(line.line_margin_pct)}
      </StatusBadge>
      {belowFloor ? (
        <div className="mt-1 text-xs md:text-[10px]" onClick={(event) => event.stopPropagation()}>
          Bajo piso mínimo ({line.min_margin_pct}%)
          {line.margin_approved_by_user_id ? (
            <span className="ml-1 text-emerald-700">Margen autorizado</span>
          ) : (
            <div className="mt-1 space-y-1">
              <select
                className={`w-full bg-white ${FIELD}`}
                aria-label={`Motivo del margen línea ${line.line_number}`}
                value={ctx.reason}
                onChange={(event) => ctx.onReason(event.target.value)}
              >
                <option value="COMPETITOR_MATCH">Igualar competencia</option>
                <option value="STRATEGIC_ACCOUNT">Cuenta estratégica</option>
                <option value="VOLUME_BUNDLE">Paquete por volumen</option>
                <option value="CLEARANCE">Salida de inventario</option>
              </select>
              <input
                className={`w-full ${FIELD}`}
                placeholder="PIN supervisor"
                type="password"
                autoComplete="off"
                value={ctx.pin}
                onChange={(event) => ctx.onPin(event.target.value)}
              />
              {ctx.sandboxMode ? <div className={HINT}>Demo: usa el PIN de supervisor configurado</div> : null}
              <ActionButton
                variant="ghost"
                className="px-0 py-0 text-xs md:text-[11px]"
                onClick={() => {
                  ctx.onPatch({
                    lineId: line.id,
                    margin_override: { reason_code: ctx.reason, supervisor_pin: ctx.pin },
                  });
                  ctx.onPin("");
                }}
              >
                Autorizar margen
              </ActionButton>
            </div>
          )}
        </div>
      ) : null}
    </>
  );
}

/** Mark as pending, restore and discard. The buttons sit side by side on a phone. */
export function LineStateActions({ line, ctx }: LinePartProps) {
  if (!isDraft(ctx)) return null;
  const actions: Array<{ label: string; patch: Record<string, unknown> }> = [];
  if (line.unmatched_kind === "NOT_IN_CATALOG" && !isUnquoted(line) && !line.matched_sku_id) {
    actions.push({ label: "No lo manejamos", patch: { mark_not_carried: true } });
  }
  if (line.traffic_light === "RED" && !isUnquoted(line)) {
    actions.push({ label: "Marcar Por Cotizar", patch: { status_override: "POR_COTIZAR" } });
  }
  if (isUnquoted(line)) actions.push({ label: "Restaurar línea", patch: { status_override: "ACTIVE" } });
  if (line.status_override !== "DISCARDED") {
    actions.push({ label: "Descartar línea", patch: { discard_line: true } });
  }
  return (
    <div className="flex flex-wrap gap-x-4 md:block">
      {actions.map((action) => (
        <button
          key={action.label}
          className="block py-2 text-slate-700 underline md:mt-1 md:py-0"
          onClick={(event) => {
            event.stopPropagation();
            ctx.onPatch({ lineId: line.id, ...action.patch });
          }}
        >
          {action.label}
        </button>
      ))}
    </div>
  );
}

export function LineTotal({ line, ctx }: LinePartProps) {
  return isUnquoted(line) ? <span>—</span> : <MoneyCell amount={line.line_total} currency={ctx.data.quote.currency} />;
}

/** Why the line is flagged and what to do. Callers skip it when `lineReasons` is empty. */
export function LineReasons({ line, ctx }: LinePartProps) {
  return (
    <div
      className={`flex flex-wrap items-center gap-2 rounded px-2 py-1 ${
        line.traffic_light === "RED" ? "bg-rose-50 text-rose-900" : "bg-amber-50 text-amber-950"
      }`}
    >
      <ul className="min-w-0 flex-1 basis-56 space-y-0.5">
        {lineReasons(line).map((item) => (
          <li key={item.code}>
            <span className="font-medium">{item.reason}</span> {item.action}
          </li>
        ))}
      </ul>
      {isDraft(ctx) && needsReview(line) ? (
        <ActionButton
          variant="secondary"
          className="px-2 py-2 text-xs md:py-1"
          disabled={ctx.busyLine === line.id}
          onClick={(event) => {
            event.stopPropagation();
            ctx.onPatch({ lineId: line.id, confirm_review: true });
          }}
        >
          Confirmar línea: {line.sku?.erp_code}, {line.requested_qty} {line.requested_uom}
        </ActionButton>
      ) : null}
    </div>
  );
}

function formatAgeHours(ageHours: number | null | undefined): string {
  if (ageHours == null || !Number.isFinite(ageHours)) return "un tiempo desconocido";
  if (ageHours < 48) return `${Math.max(1, Math.round(ageHours))} h`;
  const days = Math.max(1, Math.round(ageHours / 24));
  return `${days} día${days === 1 ? "" : "s"}`;
}
