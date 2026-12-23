import type { SourcePreview, WorkspaceQuoteLine } from "@/lib/types";

export const QUOTE_STATUS_LABEL: Record<string, string> = {
  DRAFT: "Borrador",
  APPROVED: "Aprobada",
  SENT: "Enviada",
  WON: "Ganada",
  LOST: "Perdida",
};

export function bulkGreenShortcut(userAgent: string): string {
  return /Macintosh|Mac OS X|iPad|iPhone/.test(userAgent) ? "Cmd+Enter" : "Ctrl+Enter";
}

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
    .filter((line) => line.is_copper_indexed && line.status_override !== "DISCARDED")
    .map((line) => line.copper_age_hours)
    .filter((age): age is number => age !== null);
  if (ages.length === 0) return null;
  return Math.max(...ages);
}

export type WorkbenchEnterAction = "ignore" | "open-drawer" | "confirm-uom" | "confirm-copper" | "none";

/** Global Enter must never confirm NOM-001-SEDE; that requires an explicit click. */
export function workbenchEnterAction(args: {
  targetTag: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  patchPending: boolean;
  line: Pick<
    WorkspaceQuoteLine,
    | "traffic_light"
    | "flags"
    | "uom_confirmed_by_user_id"
    | "copper_price_confirmed_at"
    | "uom_error"
  >;
}): WorkbenchEnterAction {
  const tag = args.targetTag.toUpperCase();
  if (tag === "BUTTON" || tag === "A") return "ignore";
  if (args.ctrlKey || args.metaKey || args.altKey || args.shiftKey) return "ignore";
  if (args.patchPending) return "ignore";
  if (args.line.traffic_light === "RED") return "open-drawer";
  if (args.line.flags.includes("UOM_ERROR") || args.line.uom_error) return "none";
  if (args.line.flags.includes("UOM_CONVERTED") && !args.line.uom_confirmed_by_user_id) {
    return "confirm-uom";
  }
  if (args.line.flags.includes("STALE_COPPER") && !args.line.copper_price_confirmed_at) {
    return "confirm-copper";
  }
  return "none";
}

export function seriesMountCue(line: Pick<WorkspaceQuoteLine, "sku" | "compatibility_notes">): string | null {
  const parts = [line.sku?.canonical_brand, line.sku?.busbar_family, line.sku?.mount, line.compatibility_notes]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));
  return parts.length ? parts.join(" · ") : null;
}
