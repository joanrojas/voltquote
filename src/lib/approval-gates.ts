import type { CanonicalCustomerRecord, Distributor, Quote } from "@voltquote/schema";
import { needsDeliveryReconfirm } from "./delivery-time";
import {
  flagReason,
  isMissingBoxSizeQuestion,
  needsReadingReview,
  pendingReviewFlags,
  requiresNomDisclaimer,
} from "./exception-review";
import { isNotCarriedLine } from "./not-carried";
import type { AppUser, ApprovalGateResult, CreditHoldView, StoredRfq, WorkspaceQuoteLine } from "./types";

const CREDIT_HOLD_LABEL: Record<string, string> = {
  HOLD: "Crédito en revisión",
  OVERDUE: "Crédito con pagos vencidos",
  INACTIVE: "Cliente inactivo",
};

/** An acknowledgement covers one buyer and one credit status. */
export function creditHoldView(
  stored: Pick<StoredRfq, "rfq" | "credit_hold_ack">,
  customer: CanonicalCustomerRecord | null,
): CreditHoldView | null {
  const status = String(customer?.credit_status ?? "").toUpperCase();
  const label = CREDIT_HOLD_LABEL[status];
  if (!label) return null;
  const ack = stored.credit_hold_ack;
  return {
    status,
    label,
    acknowledged: ack?.credit_status === status && ack.customer_id === stored.rfq.customer_id,
  };
}

function activeLines(lines: WorkspaceQuoteLine[]): WorkspaceQuoteLine[] {
  return lines.filter(
    (line) =>
      line.status_override !== "POR_COTIZAR" &&
      line.status_override !== "DISCARDED" &&
      !isNotCarriedLine(line),
  );
}

function approvalSnapshotMatches(line: WorkspaceQuoteLine): boolean {
  const snapshot = line.approval_snapshot;
  if (!snapshot) return false;
  return (
    snapshot.sku_code === line.matched_sku_id &&
    snapshot.quantity === line.requested_qty &&
    snapshot.uom === line.requested_uom &&
    snapshot.discount_pct === line.discount_pct &&
    snapshot.margin_pct === line.line_margin_pct
  );
}

function confirmationHolds(line: WorkspaceQuoteLine, confirmed: boolean): boolean {
  return confirmed && approvalSnapshotMatches(line);
}

function redResolved(line: WorkspaceQuoteLine): boolean {
  if (line.status_override === "POR_COTIZAR" || line.status_override === "DISCARDED" || isNotCarriedLine(line)) {
    return true;
  }
  if (line.traffic_light !== "RED") return true;
  const onlyMargin =
    line.flags.includes("BELOW_MARGIN_FLOOR") &&
    !line.flags.includes("ZERO_STOCK") &&
    !line.flags.includes("LINE_VALUE_OUTLIER") &&
    !line.flags.includes("UOM_ERROR") &&
    !line.uom_error &&
    line.match_type !== "UNMATCHED" &&
    Boolean(line.margin_override_reason) &&
    confirmationHolds(line, Boolean(line.margin_approved_by_user_id));
  return onlyMargin;
}

export function evaluateApprovalGates(
  quote: Quote,
  lines: WorkspaceQuoteLine[],
  distributor: Distributor,
  _user: AppUser,
  customerId?: string | null,
  creditHold: CreditHoldView | null = null,
): ApprovalGateResult[] {
  const live = activeLines(lines);

  const redIds = live.filter((line) => !redResolved(line)).map((line) => line.id);
  const uomIds = live
    .filter(
      (line) =>
        line.flags.includes("UOM_CONVERTED") &&
        !confirmationHolds(line, Boolean(line.uom_confirmed_by_user_id)),
    )
    .map((line) => line.id);
  const reviewLines = live.filter((line) => pendingReviewFlags(line).length > 0);
  const reviewReasons = [
    ...new Set(
      reviewLines.flatMap((line) => pendingReviewFlags(line).map((flag) => flagReason(flag).reason)),
    ),
  ];
  const deliveryIds = live.filter(needsDeliveryReconfirm).map((line) => line.id);
  const creditBlocked = creditHold !== null && !creditHold.acknowledged;
  const readingIds = live.filter(needsReadingReview).map((line) => line.id);
  const eqIds = live
    .filter((line) => requiresNomDisclaimer(line) && !line.equivalent_confirmed_by_user_id)
    .map((line) => line.id);
  const copperIds = live
    .filter(
      (line) =>
        line.is_copper_indexed &&
        line.flags.includes("STALE_COPPER") &&
        !confirmationHolds(line, Boolean(line.copper_price_confirmed_at)),
    )
    .map((line) => line.id);
  const marginIds = live
    .filter(
      (line) =>
        line.flags.includes("BELOW_MARGIN_FLOOR") &&
        !(
          line.margin_override_reason &&
          confirmationHolds(line, Boolean(line.margin_approved_by_user_id))
        ),
    )
    .map((line) => line.id);

  const headerBlocked =
    !quote.currency ||
    !quote.fx_rate_applied ||
    quote.fx_rate_applied <= 0 ||
    !quote.valid_until ||
    !distributor.id;
  const pricedLines = live.filter((line) => Boolean(line.matched_sku_id) && line.line_subtotal > 0);
  const packSizeIds = live.filter((line) => isMissingBoxSizeQuestion(line.uom_error)).map((line) => line.id);

  return [
    {
      code: "UNRESOLVED_RED_LINES",
      blocked: redIds.length > 0,
      message:
        redIds.length > 0
          ? `${redIds.length} línea(s) en Rojo requieren acción o marcarse Por Cotizar`
          : "Sin líneas Rojas pendientes",
      line_ids: redIds,
    },
    {
      code: "UNACKNOWLEDGED_UOM",
      blocked: uomIds.length > 0,
      message:
        uomIds.length > 0
          ? `${uomIds.length} conversión(es) de unidad sin confirmar`
          : "Conversiones de unidad confirmadas",
      line_ids: uomIds,
    },
    {
      code: "UNCONFIRMED_READING",
      blocked: readingIds.length > 0,
      message:
        readingIds.length > 0
          ? `${readingIds.length} línea(s) de foto o PDF con lectura sin confirmar`
          : "Lecturas de foto o PDF confirmadas",
      line_ids: readingIds,
    },
    {
      code: "UNCONFIRMED_LINE_REVIEW",
      blocked: reviewLines.length > 0,
      message:
        reviewLines.length > 0
          ? `${reviewLines.length} línea(s) por confirmar o cambiar: ${reviewReasons.join(" ")}`
          : "Líneas dudosas confirmadas",
      line_ids: reviewLines.map((line) => line.id),
    },
    {
      code: "UNCONFIRMED_DELIVERY_TIME",
      blocked: deliveryIds.length > 0,
      message:
        deliveryIds.length > 0
          ? `${deliveryIds.length} tiempo(s) de entrega por reconfirmar o quitar`
          : "Tiempos de entrega confirmados",
      line_ids: deliveryIds,
    },
    {
      code: "CREDIT_HOLD",
      blocked: creditBlocked,
      message: creditBlocked
        ? `${creditHold.label}: reconoce el aviso de crédito para aprobar`
        : "Sin avisos de crédito pendientes",
      line_ids: [],
    },
    {
      code: "UNCONFIRMED_EQUIVALENT",
      blocked: eqIds.length > 0,
      message:
        eqIds.length > 0
          ? `${eqIds.length} equivalente(s) o cambio(s) de marca sin confirmar el aviso NOM-001-SEDE`
          : "Equivalentes confirmados",
      line_ids: eqIds,
    },
    {
      code: "EXPIRED_COPPER_TTL",
      blocked: copperIds.length > 0,
      message:
        copperIds.length > 0
          ? `${copperIds.length} precio(s) de cobre superan ${distributor.copper_ttl_hours}h`
          : "Precios de cobre vigentes o confirmados",
      line_ids: copperIds,
    },
    {
      code: "BELOW_MARGIN_FLOOR",
      blocked: marginIds.length > 0,
      message:
        marginIds.length > 0
          ? `${marginIds.length} línea(s) bajo piso de margen — requieren PIN de supervisor`
          : "Márgenes dentro de piso o autorizados",
      line_ids: marginIds,
    },
    {
      code: "UNASSIGNED_CUSTOMER",
      blocked: customerId === null,
      message: customerId === null ? "Cliente sin asignar: elige el cliente para poder aprobar" : "Cliente asignado",
      line_ids: [],
    },
    {
      code: "INCOMPLETE_QUOTE_HEADER",
      blocked: headerBlocked || !lines.length,
      message:
        headerBlocked || !lines.length
          ? "Falta cliente, moneda, tipo de cambio, vigencia o partidas"
          : "Encabezado completo",
      line_ids: [],
    },
    {
      code: "UNRESOLVED_PACK_SIZE",
      blocked: packSizeIds.length > 0,
      message:
        packSizeIds.length > 0
          ? `${packSizeIds.length} línea(s) esperan cuántas piezas trae la caja`
          : "Tamaños de caja confirmados",
      line_ids: packSizeIds,
    },
    {
      code: "NO_PRICED_LINES",
      blocked: pricedLines.length === 0,
      message:
        pricedLines.length === 0
          ? "No se puede aprobar una cotización en $0.00 — cotiza al menos una partida"
          : "Hay partidas cotizadas",
      line_ids: [],
    },
  ];
}

export function gatesAreClear(gates: ApprovalGateResult[]): boolean {
  return gates.every((gate) => !gate.blocked);
}

export const NOM_EQUIVALENT_DISCLAIMER =
  "Las partidas marcadas como Equivalente son referencias comerciales sugeridas; no se garantiza cumplimiento NOM-001-SEDE / UVIE ni compatibilidad física de montaje sin validación previa del ingeniero responsable de obra.";

export const COPPER_VALIDITY_DISCLAIMER =
  "Los precios de cables y conductores de cobre están sujetos a variación diaria del metal y tipo de cambio; vigencia máxima de 24 a 48 horas.";

export const CFDI_NOTICE =
  "Documento informativo de cotización. La facturación electrónica CFDI 4.0 se emitirá desde el ERP al confirmar orden de compra.";
