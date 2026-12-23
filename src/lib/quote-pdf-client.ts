import { newIdempotencyKey } from "./api-client";
import { quoteFileName } from "./quote-revision-view";
import type { RfqWorkspaceResponse } from "./types";

export interface QuotePdf {
  file: File;
  /** Buyer text that goes with this PDF. */
  message: string | null;
}

/** Browser only. Exports the approved revision on screen; the server rejects any other. */
export async function fetchQuotePdf(data: Pick<RfqWorkspaceResponse, "rfq" | "quote" | "revision">): Promise<QuotePdf> {
  const response = await fetch(`/api/rfqs/${data.rfq.id}/export/pdf`, {
    method: "POST",
    headers: { "Idempotency-Key": newIdempotencyKey() },
    body: JSON.stringify({ expected_revision: data.revision }),
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(payload?.error?.message ?? "No se pudo exportar el PDF. Reintenta.");
  }
  const blob = await response.blob();
  if (!blob.size) throw new Error("El PDF llegó vacío. Reintenta la descarga.");
  const summary = response.headers.get("x-whatsapp-summary");
  return {
    file: new File([blob], quoteFileName(data.quote.folio, data.revision), { type: "application/pdf" }),
    message: summary ? decodeURIComponent(summary) : null,
  };
}

export function saveFile(file: File): void {
  const url = URL.createObjectURL(file);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = file.name;
  anchor.click();
  URL.revokeObjectURL(url);
}
