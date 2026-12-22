"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api-client";
import { requestTitle } from "@/lib/plain-copy";
import type { CustomerView } from "@/lib/types";
import { isSupportedRfqUploadName, UNSUPPORTED_RFQ_UPLOAD_MESSAGE } from "@/lib/upload-limits";
import { ActionButton } from "@/components/ui/action-button";
import { AlertBanner, InlineNotice } from "@/components/ui/feedback";

export interface IntakeCreatePayload {
  golden_rfq_id?: string;
  pasted_text?: string;
  files?: File[];
  customer_id?: string;
  customer_unassigned?: boolean;
  project_name?: string;
}

const UNASSIGNED = "UNASSIGNED";

export function IntakePanel({
  customers,
  customersError,
  creating,
  createError,
  notice,
  demoExamples,
  onCreate,
  onNotice,
}: {
  customers: CustomerView[];
  customersError?: string | null;
  creating: boolean;
  createError?: string | null;
  notice?: string | null;
  /** Null outside demo mode: the section is not rendered. */
  demoExamples: Array<{ id: string; title: string }> | null;
  onCreate: (payload: IntakeCreatePayload) => void;
  onNotice: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [paste, setPaste] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [goldenId, setGoldenId] = useState("GOLD-TRAP-01");
  const [customerId, setCustomerId] = useState("");
  const [projectName, setProjectName] = useState("");
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickName, setQuickName] = useState("");
  const [quickRfc, setQuickRfc] = useState("");
  const [quickTerms, setQuickTerms] = useState("CONTADO");
  const [quickDiscount, setQuickDiscount] = useState("4");
  const [quickContact, setQuickContact] = useState("");
  const [quickPhone, setQuickPhone] = useState("");
  const [quickEmail, setQuickEmail] = useState("");
  const [choiceMissing, setChoiceMissing] = useState(false);

  const createCustomer = useMutation({
    mutationFn: () =>
      api<CustomerView>("/api/customers", {
        method: "POST",
        body: JSON.stringify({
          commercial_name: quickName,
          rfc: quickRfc || null,
          commercial_terms: quickTerms,
          default_discount_pct: Number(quickDiscount),
          contact_name: quickContact || null,
          whatsapp_phone: quickPhone || null,
          email: quickEmail || null,
        }),
      }),
    onSuccess: async (created) => {
      setCustomerId(created.id);
      setChoiceMissing(false);
      setQuickOpen(false);
      setQuickName("");
      onNotice(`Comprador ${created.commercial_name} creado`);
      await queryClient.invalidateQueries({ queryKey: ["customers"] });
    },
    onError: (error: Error) => {
      onNotice(error.message || "No se pudo crear el comprador");
    },
  });

  function buyerFields() {
    return {
      customer_id: customerId && customerId !== UNASSIGNED ? customerId : undefined,
      customer_unassigned: customerId === UNASSIGNED || undefined,
      project_name: projectName.trim() || undefined,
    };
  }

  function submit(files?: File[]) {
    if (!customerId) {
      setChoiceMissing(true);
      if (files && !files.some((file) => isSupportedRfqUploadName(file.name))) {
        onNotice(UNSUPPORTED_RFQ_UPLOAD_MESSAGE);
      }
      return;
    }
    onCreate({ files, pasted_text: paste.trim() ? paste : undefined, ...buyerFields() });
  }

  return (
    <aside className="min-w-0 space-y-4" data-testid="intake-panel">
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-panel">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Nueva cotización</h2>
        <p className="mt-1 text-sm text-slate-600">
          Sube la foto de la lista (JPG, PNG o WEBP, máx. 5 MB) o un PDF de 1 página, Excel .xlsx o CSV (máx. 4 MB).
          También puedes pegar un chat de WhatsApp o correo.
        </p>
        <label className="mt-3 block text-xs font-medium text-slate-600" htmlFor="intake-customer">
          Comprador de la nueva solicitud
        </label>
        <select
          id="intake-customer"
          className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm"
          value={customerId}
          aria-invalid={choiceMissing}
          aria-describedby={choiceMissing ? "intake-customer-error" : undefined}
          onChange={(e) => {
            setCustomerId(e.target.value);
            setChoiceMissing(false);
          }}
        >
          <option value="">Elige un cliente…</option>
          <option value={UNASSIGNED}>Cliente sin asignar (precio de lista)</option>
          {customers.map((customer) => (
            <option key={customer.id} value={customer.id}>
              {customer.commercial_name}
            </option>
          ))}
        </select>
        {choiceMissing ? (
          <p id="intake-customer-error" role="alert" className="mt-1 text-xs text-rose-700">
            Elige el cliente o «Cliente sin asignar» antes de crear la cotización.
          </p>
        ) : null}
        {customerId === UNASSIGNED ? (
          <p className="mt-1 text-xs text-slate-600">
            Se cotiza a precio de lista, sin descuento. Asigna un cliente antes de aprobar o enviar.
          </p>
        ) : null}
        <button
          type="button"
          className="mt-2 text-sm text-copper-700 underline"
          onClick={() => setQuickOpen((open) => !open)}
        >
          {quickOpen ? "Cerrar alta rápida" : "Alta rápida de comprador"}
        </button>
        {quickOpen ? (
          <div className="mt-2 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-2">
            <input
              className="w-full rounded border px-2 py-1 text-sm"
              placeholder="Nombre comercial"
              value={quickName}
              onChange={(e) => setQuickName(e.target.value)}
            />
            <input
              className="w-full rounded border px-2 py-1 text-sm"
              placeholder="RFC (opcional)"
              value={quickRfc}
              onChange={(e) => setQuickRfc(e.target.value)}
            />
            <select
              className="w-full rounded border px-2 py-1 text-sm"
              value={quickTerms}
              onChange={(e) => setQuickTerms(e.target.value)}
            >
              <option value="CONTADO">Contado</option>
              <option value="CREDITO_15D">Crédito 15 días</option>
              <option value="CREDITO_30D">Crédito 30 días</option>
              <option value="EN_REVISION">En revisión</option>
            </select>
            <input
              className="w-full rounded border px-2 py-1 text-sm"
              placeholder="Descuento predeterminado %"
              value={quickDiscount}
              onChange={(e) => setQuickDiscount(e.target.value)}
            />
            <input
              className="w-full rounded border px-2 py-1 text-sm"
              placeholder="Contacto (opcional)"
              value={quickContact}
              onChange={(e) => setQuickContact(e.target.value)}
            />
            <input
              className="w-full rounded border px-2 py-1 text-sm"
              placeholder="WhatsApp (opcional)"
              value={quickPhone}
              onChange={(e) => setQuickPhone(e.target.value)}
            />
            <input
              className="w-full rounded border px-2 py-1 text-sm"
              type="email"
              placeholder="Correo (opcional)"
              value={quickEmail}
              onChange={(e) => setQuickEmail(e.target.value)}
            />
            <ActionButton
              variant="secondary"
              className="w-full"
              disabled={!quickName.trim()}
              busy={createCustomer.isPending}
              busyLabel="Guardando comprador…"
              onClick={() => createCustomer.mutate()}
            >
              Guardar comprador
            </ActionButton>
            {createCustomer.error ? (
              <p className="text-xs text-rose-700">{(createCustomer.error as Error).message}</p>
            ) : null}
          </div>
        ) : null}
        <label className="mt-3 block text-xs font-medium text-slate-600" htmlFor="intake-project">
          Obra / Proyecto
        </label>
        <input
          id="intake-project"
          className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm"
          placeholder="Ej. Nave Apodaca etapa 2"
          value={projectName}
          onChange={(e) => setProjectName(e.target.value)}
        />
        <label
          className={`mt-3 flex h-28 cursor-pointer items-center justify-center rounded-lg border-2 border-dashed text-sm ${
            dragOver ? "border-orange-500 bg-orange-50" : "border-slate-300 bg-slate-50"
          }`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const files = [...e.dataTransfer.files];
            if (files.length && !creating) submit(files);
          }}
        >
          <input
            type="file"
            className="hidden"
            multiple
            accept=".jpg,.jpeg,.png,.webp,.pdf,.xlsx,.csv"
            disabled={creating}
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              // Reset so the same file can be retried after an error.
              e.target.value = "";
              if (files.length) submit(files);
            }}
          />
          {creating ? "Leyendo lista…" : "Soltar foto o archivo, o hacer clic"}
        </label>
        <p className="mt-2 text-xs text-slate-500">
          Puedes soltar varios Excel o CSV a la vez (máx. 8). Si también pegas texto, hazlo antes de soltarlos: todo
          entra en una sola cotización. La foto o el PDF va solo.
        </p>
        <textarea
          className="mt-3 h-28 w-full rounded-lg border border-slate-300 p-2 text-sm"
          placeholder="Pega aquí la lista de material o el mensaje del cliente…"
          value={paste}
          onChange={(e) => setPaste(e.target.value)}
        />
        <ActionButton
          className="mt-2 w-full"
          disabled={!paste.trim()}
          busy={creating}
          busyLabel="Creando cotización…"
          onClick={() => submit()}
        >
          Crear desde texto
        </ActionButton>
      </section>

      {demoExamples ? (
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-panel" data-testid="demo-examples">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Ejemplos de la demo</h2>
          <select
            aria-label="Ejemplo de la demo"
            className="mt-3 w-full rounded-lg border border-slate-300 p-2 text-sm"
            value={goldenId}
            onChange={(e) => setGoldenId(e.target.value)}
          >
            {demoExamples.map((item) => (
              <option key={item.id} value={item.id}>
                {item.id} · {requestTitle(item.title)}
              </option>
            ))}
          </select>
          <ActionButton
            variant="secondary"
            className="mt-2 w-full"
            busy={creating}
            busyLabel="Cargando ejemplo…"
            onClick={() =>
              onCreate({
                golden_rfq_id: goldenId,
                ...buyerFields(),
              })
            }
          >
            Cargar ejemplo
          </ActionButton>
        </section>
      ) : null}
      {notice ? <InlineNotice>{notice}</InlineNotice> : null}
      {createError ? <AlertBanner>{createError}</AlertBanner> : null}
      {customersError ? <AlertBanner>{customersError}</AlertBanner> : null}
    </aside>
  );
}
