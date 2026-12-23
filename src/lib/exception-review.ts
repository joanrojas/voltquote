import { MISSING_BOX_SIZE_QUESTION, trafficLightFor } from "@voltquote/pricing";
import type { MatchType, QuoteLineFlag, TrafficLight } from "@voltquote/schema";
import {
  confirmedDeliveryTime,
  deliveryTimeCoversZeroStock,
  hasMountConflict,
  needsDeliveryReconfirm,
} from "./delivery-time";
import type { WorkspaceQuoteLine } from "./types";

export function isDiscardedLine(line: Pick<WorkspaceQuoteLine, "status_override">): boolean {
  return line.status_override === "DISCARDED";
}

export function isPorCotizarLine(line: Pick<WorkspaceQuoteLine, "status_override">): boolean {
  return line.status_override === "POR_COTIZAR";
}

/** The distributor does not sell what the buyer asked for. */
export function isNotCarriedLine(line: Pick<WorkspaceQuoteLine, "status_override">): boolean {
  return line.status_override === "NOT_CARRIED";
}

/** A line that is part of the quote: it has a price, or it still needs one before approval. */
export function isLiveLine(line: Pick<WorkspaceQuoteLine, "status_override">): boolean {
  return !isDiscardedLine(line) && !isPorCotizarLine(line) && !isNotCarriedLine(line);
}

export function requiresNomDisclaimer(
  line: Pick<WorkspaceQuoteLine, "match_type" | "nom_disclaimer_required">,
): boolean {
  if (line.match_type === "EQUIVALENT") return true;
  return Boolean(line.nom_disclaimer_required);
}

const REVIEW_FLAGS: QuoteLineFlag[] = ["AMBIGUOUS_MATCH", "MISSING_SPEC", "POLES_UNCONFIRMED", "LOW_STOCK"];

const FLAG_REASONS: Record<QuoteLineFlag, { reason: string; action: string }> = {
  STALE_COPPER: {
    reason: "El precio de cobre ya venció.",
    action: "Verifica el precio vigente y confírmalo.",
  },
  UOM_CONVERTED: {
    reason: "La unidad pedida se convirtió a la unidad de venta.",
    action: "Revisa la conversión y confirma la unidad.",
  },
  UOM_ROUNDING: {
    reason: "La cantidad se redondeó al empaque completo.",
    action: "Confirma con el cliente que acepta el empaque completo.",
  },
  UOM_ERROR: {
    reason: "La unidad pedida no se puede convertir para este SKU.",
    action: "Cambia la unidad o el SKU, o márcala Por Cotizar.",
  },
  BELOW_MARGIN_FLOOR: {
    reason: "El margen quedó bajo el piso mínimo.",
    action: "Baja el descuento o pide autorización con PIN de supervisor.",
  },
  LOW_STOCK: {
    reason: "La existencia no cubre la cantidad cotizada.",
    action: "Ajusta la cantidad o el SKU, o confirma que se cotiza con surtido pendiente.",
  },
  ZERO_STOCK: {
    reason: "No hay existencia en ninguna sucursal.",
    action: "Escribe el tiempo de entrega para cotizarla con precio, elige otro SKU o márcala Por Cotizar.",
  },
  EQUIVALENT_SUGGESTED: {
    reason: "Se propone una marca o serie distinta a la solicitada.",
    action: "Revisa el montaje y confirma el aviso NOM, o elige otro SKU.",
  },
  MISSING_SPEC: {
    reason: "Falta un dato técnico en lo solicitado.",
    action: "Valida el dato con el cliente y confirma el SKU, o cámbialo.",
  },
  AMBIGUOUS_MATCH: {
    reason: "La descripción puede corresponder a más de un SKU.",
    action: "Compara el SKU con lo solicitado y confírmalo, o elige otro.",
  },
  LINE_VALUE_OUTLIER: {
    reason: "El importe es inusualmente alto; puede haber un error de unidad.",
    action: "Corrige la unidad o la cantidad, o márcala Por Cotizar.",
  },
  USD_FX_APPLIED: {
    reason: "El precio de lista está en dólares.",
    action: "Verifica el tipo de cambio de la cotización.",
  },
  POLES_UNCONFIRMED: {
    reason: "El cliente no indicó el número de polos.",
    action: "Valida los polos con el cliente y confirma el SKU, o cámbialo.",
  },
};

export function flagReason(flag: QuoteLineFlag): { reason: string; action: string } {
  return FLAG_REASONS[flag];
}

/** Flags that only a person can clear, minus those confirmed for this exact SKU, quantity and unit. */
export function pendingReviewFlags(
  line: Pick<
    WorkspaceQuoteLine,
    "flags" | "matched_sku_id" | "requested_qty" | "requested_uom" | "review_confirmation"
  >,
): QuoteLineFlag[] {
  if (!line.matched_sku_id) return [];
  const confirmation = line.review_confirmation;
  const confirmed =
    confirmation &&
    confirmation.sku_code === line.matched_sku_id &&
    confirmation.quantity === line.requested_qty &&
    confirmation.uom === line.requested_uom
      ? confirmation.flags
      : [];
  return line.flags.filter((flag) => REVIEW_FLAGS.includes(flag) && !confirmed.includes(flag));
}

export interface LineAttentionReason {
  code: string;
  reason: string;
  action: string;
}

/** Why a yellow or red line needs a person, and what to do about it. */
export function lineAttentionReasons(line: WorkspaceQuoteLine): LineAttentionReason[] {
  if (!line.matched_sku_id || line.match_type === "UNMATCHED") {
    return [
      line.not_in_catalog
        ? {
            code: "NOT_IN_CATALOG",
            reason: "No está en tu catálogo.",
            action: "Avísale al cliente con un toque, o búscalo con otro nombre.",
          }
        : {
            code: "UNMATCHED",
            reason: "No entendí esta línea.",
            action: "Búscala en el catálogo, pregúntale al cliente o márcala Por Cotizar.",
          },
    ];
  }
  const flags = new Set(resolvedFlags(line).filter((flag) => flag !== "USD_FX_APPLIED"));
  if (lineUomError(line)) flags.add("UOM_ERROR");
  if (requiresNomDisclaimer(line) && !line.equivalent_confirmed_by_user_id) flags.add("EQUIVALENT_SUGGESTED");
  const reasons: LineAttentionReason[] = [...flags].map((flag) => ({ code: flag, ...FLAG_REASONS[flag] }));
  if (needsReadingReview(line)) {
    reasons.push({
      code: "READING",
      reason: "La lectura de la foto o PDF es dudosa.",
      action: "Compárala con el original y confirma la lectura.",
    });
  }
  if (needsDeliveryReconfirm(line)) {
    reasons.push({
      code: "DELIVERY_TIME_RECONFIRM",
      reason: "El tiempo de entrega se indicó para otra cantidad, unidad o existencia.",
      action: "Reconfírmalo, cámbialo o quítalo.",
    });
  } else if (deliveryTimeCoversZeroStock(line)) {
    reasons.push({
      code: "ZERO_STOCK_WITH_DELIVERY",
      reason: "Sin existencia: se cotiza con el tiempo de entrega indicado.",
      action: "No bloquea la aprobación.",
    });
  } else if (flags.has("ZERO_STOCK") && confirmedDeliveryTime(line) && hasMountConflict(line)) {
    reasons.push({
      code: "MOUNT_CONFLICT",
      reason: "El tiempo de entrega no resuelve la incompatibilidad de montaje.",
      action: "Elige otro SKU o márcala Por Cotizar.",
    });
  }
  return reasons;
}

export function lineStatusLabel(line: Pick<WorkspaceQuoteLine, "status_override" | "traffic_light">): string {
  if (isDiscardedLine(line)) return "Descartada";
  if (isPorCotizarLine(line)) return "Por cotizar";
  if (isNotCarriedLine(line)) return "No lo manejamos";
  if (line.traffic_light === "GREEN") return "Verde";
  return line.traffic_light === "YELLOW" ? "Revisar" : "Bloqueada";
}

export function resolvedFlags(line: WorkspaceQuoteLine): QuoteLineFlag[] {
  const pendingReview = pendingReviewFlags(line);
  return line.flags.filter((flag) => {
    if (REVIEW_FLAGS.includes(flag)) return pendingReview.includes(flag);
    if ((flag === "UOM_CONVERTED" || flag === "UOM_ROUNDING") && line.uom_confirmed_by_user_id) {
      return false;
    }
    if (flag === "ZERO_STOCK" && deliveryTimeCoversZeroStock(line)) return false;
    if (flag === "STALE_COPPER" && line.copper_price_confirmed_at) return false;
    if (flag === "BELOW_MARGIN_FLOOR" && line.margin_approved_by_user_id) return false;
    if (flag === "EQUIVALENT_SUGGESTED" && line.equivalent_confirmed_by_user_id) return false;
    return true;
  });
}

export function trafficMatchType(line: WorkspaceQuoteLine): MatchType {
  if (requiresNomDisclaimer(line) && !line.equivalent_confirmed_by_user_id) {
    return "EQUIVALENT";
  }
  if (
    (line.match_type === "EQUIVALENT" || line.match_type === "MANUAL") &&
    line.equivalent_confirmed_by_user_id
  ) {
    return "EXACT";
  }
  return line.match_type;
}

export function lineUomError(line: Pick<WorkspaceQuoteLine, "flags" | "uom_error">): string | null {
  if (line.uom_error) return line.uom_error;
  if (line.flags.includes("UOM_ERROR")) return "UOM_ERROR";
  return null;
}

/** A doubtful photo/PDF reading needs a person, even when the match itself is exact. */
export function needsReadingReview(
  line: Pick<WorkspaceQuoteLine, "reading_note" | "reading_confirmed_by_user_id">,
): boolean {
  return Boolean(line.reading_note) && !line.reading_confirmed_by_user_id;
}

export function isMissingBoxSizeQuestion(error: string | null | undefined): boolean {
  return error === MISSING_BOX_SIZE_QUESTION;
}

export function effectiveTrafficLight(line: WorkspaceQuoteLine): TrafficLight {
  if (line.match_type === "UNMATCHED" || !line.matched_sku_id) return "RED";
  const uomError = lineUomError(line);
  const missingBox = isMissingBoxSizeQuestion(uomError);
  if (uomError && !missingBox) return "RED";
  const flags = missingBox ? resolvedFlags(line).filter((flag) => flag !== "UOM_ERROR") : resolvedFlags(line);
  const light = trafficLightFor(flags, trafficMatchType(line), missingBox ? null : uomError);
  if (missingBox && light !== "RED") return "YELLOW";
  const needsAttention =
    needsReadingReview(line) || needsDeliveryReconfirm(line) || line.flags.includes("ZERO_STOCK");
  return light === "GREEN" && needsAttention ? "YELLOW" : light;
}

export function applyEffectiveTrafficLight(line: WorkspaceQuoteLine): WorkspaceQuoteLine {
  if (line.status_override === "DISCARDED") return line;
  line.traffic_light = effectiveTrafficLight(line);
  return line;
}

export function isExceptionLine(
  line: Pick<WorkspaceQuoteLine, "status_override" | "traffic_light">,
): boolean {
  if (isDiscardedLine(line) || isNotCarriedLine(line)) return false;
  if (isPorCotizarLine(line)) return true;
  return line.traffic_light === "RED" || line.traffic_light === "YELLOW";
}

export function isReadyGreenLine(
  line: Pick<WorkspaceQuoteLine, "status_override" | "traffic_light">,
): boolean {
  return line.status_override === "ACTIVE" && line.traffic_light === "GREEN";
}

export function partitionExceptionReview(lines: WorkspaceQuoteLine[]): {
  exceptions: WorkspaceQuoteLine[];
  greens: WorkspaceQuoteLine[];
} {
  const live = lines.filter((line) => !isDiscardedLine(line));
  return {
    exceptions: live.filter(isExceptionLine),
    greens: live.filter(isReadyGreenLine),
  };
}

export function inboxItemHasExceptions(traffic: {
  red: number;
  yellow: number;
  por_cotizar: number;
}): boolean {
  return traffic.red > 0 || traffic.yellow > 0 || traffic.por_cotizar > 0;
}

function brandText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase();
}

export function knownBrandKey(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = brandText(value);
  if (text === "SQUARE_D" || /SQUARE[\s_]*D|SCHNEIDER|\bSQD\b|\bQO\d|\bQOB\d|\bQO\b/.test(text)) {
    return "SQUARE_D";
  }
  if (text === "SIEMENS" || /SIEMENS|\bQP\b|\bQ[123]\d{2}\b/.test(text)) return "SIEMENS";
  if (text === "ABB" || /\bABB\b|SH200|\bSH2\d{2}/.test(text)) return "ABB";
  if (text === "EATON" || /EATON|\bBR\d|\bBR\b/.test(text)) return "EATON";
  if (text === "CONDUMEX" || /CONDUMEX/.test(text)) return "CONDUMEX";
  if (text === "VIAKON" || /VIAKON/.test(text)) return "VIAKON";
  if (text === "IUSA" || /IUSA/.test(text)) return "IUSA";
  if (text === "LEVITON" || /LEVITON/.test(text)) return "LEVITON";
  if (text === "LEGRAND" || /LEGRAND/.test(text)) return "LEGRAND";
  if (text === "MERSEN" || /MERSEN|FERRAZ/.test(text)) return "MERSEN";
  return null;
}

export function normalizeBrandKey(value: string | null | undefined): string | null {
  const known = knownBrandKey(value);
  if (known) return known;
  if (!value) return null;
  return brandText(value).replace(/[^A-Z0-9]+/g, " ").trim() || null;
}

export function brandsDiffer(left: string | null | undefined, right: string | null | undefined): boolean {
  const a = normalizeBrandKey(left);
  const b = normalizeBrandKey(right);
  return Boolean(a && b && a !== b);
}

export function requestedBrandDiffers(
  raw: string | null | undefined,
  selectedBrand: string | null | undefined,
): boolean {
  const requested = knownBrandKey(raw);
  const selected = normalizeBrandKey(selectedBrand);
  return Boolean(requested && selected && requested !== selected);
}
