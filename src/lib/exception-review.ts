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

export function effectiveTrafficLight(line: WorkspaceQuoteLine): TrafficLight {
  if (line.match_type === "UNMATCHED" || !line.matched_sku_id) return "RED";
  return trafficLightFor(resolvedFlags(line), trafficMatchType(line), null);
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

export function normalizeBrandKey(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase();
  if (/SQUARE\s*D|SCHNEIDER|\bSQD\b|\bQO\b/.test(text)) return "SQUARE_D";
  if (/SIEMENS|\bQP\b/.test(text)) return "SIEMENS";
  if (/\bABB\b|SH200/.test(text)) return "ABB";
  if (/EATON|\bBR\b/.test(text)) return "EATON";
  if (/CONDUMEX/.test(text)) return "CONDUMEX";
  if (/VIAKON/.test(text)) return "VIAKON";
  if (/IUSA/.test(text)) return "IUSA";
  if (/LEVITON/.test(text)) return "LEVITON";
  return text.replace(/[^A-Z0-9]+/g, " ").trim() || null;
}

export function brandsDiffer(left: string | null | undefined, right: string | null | undefined): boolean {
  const a = normalizeBrandKey(left);
  const b = normalizeBrandKey(right);
  return Boolean(a && b && a !== b);
}
