import type { RfqListItem } from "@/lib/types";

/** Poll the inbox while the tab is visible. Stay inside the 3-5 second window. */
export const INBOX_POLL_MS = 4_000;

export const INBOX_REFRESH_ERROR =
  "No se pudo actualizar la bandeja. Revisa tu conexión e inténtalo de nuevo.";

export const SOURCE_LOAD_ERROR =
  "No se pudo cargar el archivo original. Recarga la página o pide la lista de nuevo.";

const DOCUMENT_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);

export function arrivalToast(channel: string): string {
  switch (channel) {
    case "EMAIL":
      return "Nueva solicitud por correo";
    case "WHATSAPP":
      return "Nueva solicitud por WhatsApp";
    case "WEB":
      return "Nueva solicitud desde la web";
    default:
      return "Nueva solicitud";
  }
}

export function inboxRefreshError(error: unknown): string {
  const message = error instanceof Error ? error.message.trim() : "";
  if (message && /[A-Za-záéíóúñÁÉÍÓÚÑ]/.test(message) && !/^Error \d+$/.test(message)) {
    return message;
  }
  return INBOX_REFRESH_ERROR;
}

/** First successful load seeds the known set and never toasts existing rows. */
export function newInboxArrivals(
  knownIds: Set<string> | null,
  items: Array<Pick<RfqListItem, "rfq">>,
): Array<Pick<RfqListItem, "rfq">> {
  if (!knownIds) return [];
  return items.filter((item) => !knownIds.has(item.rfq.id));
}

export function arrivalNotice(arrivals: Array<Pick<RfqListItem, "rfq">>): string | null {
  if (arrivals.length === 0) return null;
  if (arrivals.length === 1) return arrivalToast(arrivals[0]!.rfq.channel);
  const channels = [...new Set(arrivals.map((item) => arrivalToast(item.rfq.channel)))];
  if (channels.length === 1) return `${arrivals.length} ${channels[0]!.replace(/^Nueva solicitud/, "solicitudes nuevas")}`;
  return `Llegaron ${arrivals.length} solicitudes nuevas`;
}

export function isOriginalMediaFile(file: { name: string; mime: string }): boolean {
  if (DOCUMENT_MIMES.has(file.mime)) return true;
  return /\.(jpe?g|png|webp|pdf)$/i.test(file.name);
}

export function originalMediaFile(
  files: Array<{ name: string; mime: string }> | undefined,
): { name: string; mime: string } | null {
  return files?.find(isOriginalMediaFile) ?? null;
}

export function originalSourceLabel(args: {
  channel: string;
  previewKind: string;
  media: { name: string; mime: string } | null;
}): string {
  if (args.media?.mime === "application/pdf" || /\.pdf$/i.test(args.media?.name ?? "")) {
    return "PDF original";
  }
  if (args.media) return "Foto original";
  if (args.channel === "EMAIL") return "Correo original";
  if (args.channel === "WHATSAPP") return "Mensaje original de WhatsApp";
  if (args.previewKind === "DOCUMENT") return "Foto o PDF original";
  return "Lista original";
}

export function shouldOpenOriginalByDefault(args: {
  channel: string;
  previewKind: string;
  hasMedia: boolean;
}): boolean {
  return args.hasMedia || args.previewKind === "DOCUMENT" || args.channel === "EMAIL";
}
