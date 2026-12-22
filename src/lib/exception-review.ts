import { trafficLightFor } from "@voltquote/pricing";
import type { MatchType, QuoteLineFlag, TrafficLight } from "@voltquote/schema";
import type { WorkspaceQuoteLine } from "./types";

export function isDiscardedLine(line: Pick<WorkspaceQuoteLine, "status_override">): boolean {
  return line.status_override === "DISCARDED";
}

export function isPorCotizarLine(line: Pick<WorkspaceQuoteLine, "status_override">): boolean {
  return line.status_override === "POR_COTIZAR";
}

export function requiresNomDisclaimer(
  line: Pick<WorkspaceQuoteLine, "match_type" | "nom_disclaimer_required">,
): boolean {
  if (line.match_type === "EQUIVALENT") return true;
  return Boolean(line.nom_disclaimer_required);
}

export function resolvedFlags(line: WorkspaceQuoteLine): QuoteLineFlag[] {
  return line.flags.filter((flag) => {
    if ((flag === "UOM_CONVERTED" || flag === "UOM_ROUNDING") && line.uom_confirmed_by_user_id) {
      return false;
    }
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

export function effectiveTrafficLight(line: WorkspaceQuoteLine): TrafficLight {
  if (line.match_type === "UNMATCHED" || !line.matched_sku_id) return "RED";
  const uomError = lineUomError(line);
  if (uomError) return "RED";
  const light = trafficLightFor(resolvedFlags(line), trafficMatchType(line), uomError);
  return light === "GREEN" && needsReadingReview(line) ? "YELLOW" : light;
}

export function applyEffectiveTrafficLight(line: WorkspaceQuoteLine): WorkspaceQuoteLine {
  if (line.status_override === "DISCARDED") return line;
  line.traffic_light = effectiveTrafficLight(line);
  return line;
}

export function isExceptionLine(
  line: Pick<WorkspaceQuoteLine, "status_override" | "traffic_light">,
): boolean {
  if (isDiscardedLine(line)) return false;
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
