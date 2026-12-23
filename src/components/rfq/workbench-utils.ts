import { isDiscardedLine, isNotCarriedLine } from "@/lib/exception-review";
import type { SourcePreview, WorkspaceQuoteLine } from "@/lib/types";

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

const SEGMENT_LABEL: Record<string, string> = {
  MOSTRADOR: "Mostrador",
  ELECTRICISTA: "Electricista",
  CONTRATISTA: "Contratista",
  TABLERISTA: "Tablerista",
  INDUSTRIAL_MRO: "Industrial",
};

export function segmentLabel(segment: string): string {
  return SEGMENT_LABEL[segment] ?? segment;
}

export const SOURCE_KIND_LABEL: Record<SourcePreview["kind"], string> = {
  TEXT: "Texto",
  EXCEL: "Excel",
  CSV: "CSV",
  DOCUMENT: "Foto o PDF",
  MULTI: "Varios archivos",
};

/** Anchor used to bring a line into view from the header. */
export function lineElementId(lineId: string): string {
  return `partida-${lineId}`;
}

/** Oldest server-computed copper age among live copper-indexed lines. Display only. */
export function oldestCopperAgeHours(lines: WorkspaceQuoteLine[]): number | null {
  const ages = lines
    .filter((line) => line.is_copper_indexed && !isDiscardedLine(line) && !isNotCarriedLine(line))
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
