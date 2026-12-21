import type { WorkspaceQuoteLine } from "@/lib/types";

export const QUOTE_STATUS_LABEL: Record<string, string> = {
  DRAFT: "Borrador",
  APPROVED: "Aprobada",
  SENT: "Enviada",
  WON: "Ganada",
  LOST: "Perdida",
};

export function channelLabel(channel: string): string {
  switch (channel) {
    case "WEB":
      return "Web";
    case "EMAIL":
      return "Correo";
    case "WHATSAPP":
      return "WhatsApp";
    default:
      return channel;
  }
}

/** Oldest server-computed copper age among live copper-indexed lines. Display only. */
export function oldestCopperAgeHours(lines: WorkspaceQuoteLine[]): number | null {
  const ages = lines
    .filter((line) => line.is_copper_indexed && line.status_override !== "DISCARDED")
    .map((line) => line.copper_age_hours)
    .filter((age): age is number => age !== null);
  if (ages.length === 0) return null;
  return Math.max(...ages);
}

export function seriesMountCue(line: Pick<WorkspaceQuoteLine, "sku" | "compatibility_notes">): string | null {
  const parts = [line.sku?.canonical_brand, line.sku?.busbar_family, line.sku?.mount, line.compatibility_notes]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));
  return parts.length ? parts.join(" · ") : null;
}
