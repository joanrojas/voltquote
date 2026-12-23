"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { ActionButton, actionClass } from "@/components/ui/action-button";
import { Dialog } from "@/components/ui/dialog";
import { AlertBanner } from "@/components/ui/feedback";
import { api } from "@/lib/api-client";
import type { WithContactWarnings } from "@/lib/customer-service";
import { normalizePhone, whatsappChatLink } from "@/lib/phone";
import { fetchQuotePdf, saveFile } from "@/lib/quote-pdf-client";
import type { CustomerView, RfqWorkspaceResponse } from "@/lib/types";
import { usePhoneLayout } from "@/lib/use-phone-layout";

function canShareFile(file: File): boolean {
  return typeof navigator.canShare === "function" && navigator.canShare({ files: [file] });
}

/**
 * Opens the rep's own WhatsApp with the approved quote ready. VoltQuote cannot see
 * whether the rep pressed send, so the quote becomes SENT only when the rep says so.
 */
export function SendWhatsApp({
  data,
  busy,
  error,
  onMarkSent,
}: {
  data: RfqWorkspaceResponse;
  busy: boolean;
  error: string | null;
  onMarkSent: () => void;
}) {
  const queryClient = useQueryClient();
  const phoneLayout = usePhoneLayout();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [opened, setOpened] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const customerId = data.rfq.customer_id;

  const customers = useQuery({
    queryKey: ["customers"],
    queryFn: () => api<{ items: CustomerView[] }>("/api/customers"),
    enabled: open,
  });
  const customer = customers.data?.items.find((item) => item.id === customerId) ?? null;
  const phone = normalizePhone(customer?.whatsapp_phone);

  // Prepared before the tap: phones refuse to share a file that is still loading. An approved revision never changes.
  const pdf = useQuery({
    queryKey: ["quote-pdf", data.rfq.id, data.revision],
    queryFn: () => fetchQuotePdf(data),
    enabled: open && Boolean(phone),
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const savePhone = useMutation({
    mutationFn: () =>
      api<WithContactWarnings<CustomerView>>(`/api/customers/${encodeURIComponent(customerId ?? "")}`, {
        method: "PATCH",
        body: JSON.stringify({ whatsapp_phone: draft.trim() }),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["customers"] });
      setEditing(false);
      setOpened(false);
    },
  });

  const close = useCallback(() => setOpen(false), []);
  const message = pdf.data?.message ?? data.whatsapp_summary ?? "";
  const link = pdf.data ? whatsappChatLink(phone, message) : null;
  const canShare = phoneLayout && pdf.data ? canShareFile(pdf.data.file) : false;
  const askPhone = Boolean(customer) && (editing || !phone);
  const working = busy || savePhone.isPending;

  async function share(file: File) {
    setShareError(null);
    try {
      await navigator.share({ files: [file], text: message });
      setOpened(true);
    } catch (reason) {
      // Closing the share sheet is not an error.
      if (reason instanceof DOMException && reason.name === "AbortError") return;
      setShareError("No se pudo abrir el menú para compartir. Usa «Abrir chat» y adjunta el PDF.");
    }
  }

  return (
    // Workbench shortcuts listen on window and must not act on the lines behind the dialog.
    <div
      onKeyDown={(event) => {
        if (event.key !== "Escape") event.stopPropagation();
      }}
    >
      <ActionButton
        onClick={() => {
          setOpened(false);
          setEditing(false);
          setShareError(null);
          savePhone.reset();
          setOpen(true);
        }}
      >
        Enviar por WhatsApp
      </ActionButton>
      <Dialog
        open={open}
        title="Enviar por WhatsApp"
        description="Se abre tu WhatsApp con la cotización lista. Tú la envías."
        onClose={close}
        closeDisabled={working}
      >
        <div className="space-y-3 text-sm" data-testid="send-whatsapp">
          {customers.isLoading ? <p className="text-slate-600">Buscando el WhatsApp del cliente…</p> : null}
          {customers.error || (customers.data && !customer) ? (
            <>
              <AlertBanner>
                {(customers.error as Error | null)?.message ??
                  "No encontramos al cliente de esta cotización. Recarga la página."}
              </AlertBanner>
              <ActionButton variant="secondary" onClick={() => void customers.refetch()}>
                Reintentar
              </ActionButton>
            </>
          ) : null}

          {askPhone ? (
            <form
              noValidate
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (draft.trim()) savePhone.mutate();
              }}
            >
              <label className="block font-medium text-ink-950" htmlFor="send-whatsapp-phone">
                WhatsApp de {customer?.commercial_name}
              </label>
              <input
                id="send-whatsapp-phone"
                type="tel"
                inputMode="tel"
                autoComplete="off"
                placeholder="81 1234 5678"
                className="w-full rounded-lg border border-slate-300 p-2"
                value={draft}
                disabled={savePhone.isPending}
                onChange={(event) => setDraft(event.target.value)}
              />
              <p className="text-xs text-slate-600">Se guarda en el cliente para la próxima vez.</p>
              {savePhone.error ? <AlertBanner>{(savePhone.error as Error).message}</AlertBanner> : null}
              <ActionButton
                type="submit"
                className="w-full"
                disabled={!draft.trim()}
                busy={savePhone.isPending}
                busyLabel="Guardando…"
              >
                Guardar y continuar
              </ActionButton>
            </form>
          ) : null}

          {phone && !askPhone ? (
            <>
              <p>
                Para <strong>{customer?.commercial_name}</strong> · <span className="whitespace-nowrap">{phone}</span>{" "}
                <button
                  type="button"
                  className="text-copper-700 underline"
                  disabled={working}
                  onClick={() => {
                    setDraft(phone);
                    setEditing(true);
                  }}
                >
                  Cambiar número
                </button>
              </p>
              {savePhone.data?.contact_warnings.map((warning) => (
                <AlertBanner key={warning} tone="info">
                  {warning}
                </AlertBanner>
              ))}
              {pdf.isFetching ? <p className="text-slate-600">Preparando el PDF…</p> : null}
              {pdf.error && !pdf.isFetching ? (
                <>
                  <AlertBanner>{(pdf.error as Error).message}</AlertBanner>
                  <ActionButton variant="secondary" onClick={() => void pdf.refetch()}>
                    Reintentar
                  </ActionButton>
                </>
              ) : null}
              {pdf.data && link ? (
                <>
                  {canShare ? (
                    <>
                      <ActionButton
                        variant={opened ? "secondary" : "primary"}
                        className="w-full"
                        onClick={() => void share(pdf.data.file)}
                      >
                        Compartir PDF y mensaje
                      </ActionButton>
                      <p className="text-xs text-slate-600">Elige WhatsApp y el chat de {customer?.commercial_name}.</p>
                    </>
                  ) : null}
                  <a
                    href={link}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-variant={canShare || opened ? "secondary" : "primary"}
                    className={actionClass(canShare || opened ? "secondary" : "primary", "w-full")}
                    onClick={() => {
                      saveFile(pdf.data.file);
                      setOpened(true);
                    }}
                  >
                    Abrir chat
                  </a>
                  <p className="text-xs text-slate-600">
                    «Abrir chat» escribe el mensaje y descarga {pdf.data.file.name}. Adjunta el PDF en el chat antes de
                    enviar.
                  </p>
                </>
              ) : null}
              {shareError ? <AlertBanner>{shareError}</AlertBanner> : null}
              {opened ? (
                <div className="space-y-2 border-t border-slate-200 pt-3">
                  <p className="font-medium text-ink-950">¿Ya la enviaste?</p>
                  <ActionButton className="w-full" busy={busy} busyLabel="Marcando…" onClick={onMarkSent}>
                    Sí, marcar como enviada
                  </ActionButton>
                </div>
              ) : null}
              {error ? <AlertBanner>{error}</AlertBanner> : null}
            </>
          ) : null}
        </div>
      </Dialog>
    </div>
  );
}
