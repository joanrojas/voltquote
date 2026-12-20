import type { WorkspaceQuoteLine } from "./types";

export function isDiscardedLine(line: Pick<WorkspaceQuoteLine, "status_override">): boolean {
  return line.status_override === "DISCARDED";
}

export function isPorCotizarLine(line: Pick<WorkspaceQuoteLine, "status_override">): boolean {
  return line.status_override === "POR_COTIZAR";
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
