"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api-client";
import type { WithContactWarnings } from "@/lib/customer-service";
import type { CustomerDetailView, CustomerView } from "@/lib/types";

const FIELDS = [
  { key: "contact_name", label: "Nombre de contacto", type: "text" },
  { key: "whatsapp_phone", label: "WhatsApp", type: "tel" },
  { key: "email", label: "Correo", type: "email" },
] as const;

type Draft = Record<(typeof FIELDS)[number]["key"], string>;

export function CustomerContact({
  queryId,
  customer,
}: {
  queryId: string;
  customer: WithContactWarnings<CustomerDetailView>;
}) {
  const queryClient = useQueryClient();
  // `initial` is what the rep saw on opening, so only their own edits are sent.
  const [editing, setEditing] = useState<{ initial: Draft; draft: Draft } | null>(null);

  const changes = editing
    ? Object.fromEntries(
        FIELDS.filter(({ key }) => editing.draft[key].trim() !== editing.initial[key]).map(({ key }) => [
          key,
          editing.draft[key].trim() || null,
        ]),
      )
    : {};

  const save = useMutation({
    mutationFn: () =>
      api<WithContactWarnings<CustomerView>>(`/api/customers/${encodeURIComponent(customer.id)}`, {
        method: "PATCH",
        body: JSON.stringify(changes),
      }),
    onSuccess: async (updated) => {
      queryClient.setQueryData<WithContactWarnings<CustomerDetailView>>(["customer", queryId], (current) =>
        current ? { ...current, ...updated } : current,
      );
      setEditing(null);
      await queryClient.invalidateQueries({ queryKey: ["customers"] });
    },
  });

  return (
    <div className="mt-3 text-sm" data-testid="customer-contact">
      {editing ? (
        <form
          noValidate
          className="rounded border border-slate-200 p-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (Object.keys(changes).length > 0) save.mutate();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-3">
            {FIELDS.map(({ key, label, type }) => (
              <label key={key} className="block text-slate-700">
                {label}
                <input
                  className="mt-1 w-full rounded border px-2 py-1"
                  type={type}
                  value={editing.draft[key]}
                  onChange={(event) =>
                    setEditing({ ...editing, draft: { ...editing.draft, [key]: event.target.value } })
                  }
                />
              </label>
            ))}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Las cotizaciones que lleguen de este WhatsApp o correo se asignarán a este comprador. Las
            existentes no cambian.
          </p>
          {save.error ? (
            <p role="alert" className="mt-2 text-rose-700">
              {save.error.message || "No se pudo guardar el contacto"}
            </p>
          ) : null}
          <div className="mt-3 flex gap-2">
            <button
              type="submit"
              className="rounded bg-ink-950 px-3 py-2 text-white disabled:opacity-50"
              disabled={save.isPending || Object.keys(changes).length === 0}
            >
              {save.isPending ? "Guardando…" : "Guardar contacto"}
            </button>
            <button
              type="button"
              className="rounded border px-3 py-2 disabled:opacity-50"
              disabled={save.isPending}
              onClick={() => setEditing(null)}
            >
              Cancelar
            </button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600">
          <span>
            {customer.contact_name ?? "Sin contacto"} · {customer.whatsapp_phone ?? "Sin WhatsApp"} ·{" "}
            {customer.email ?? "Sin correo"}
          </span>
          <button
            type="button"
            className="text-copper-700 underline"
            onClick={() => {
              save.reset();
              const initial: Draft = {
                contact_name: customer.contact_name ?? "",
                whatsapp_phone: customer.whatsapp_phone ?? "",
                email: customer.email ?? "",
              };
              setEditing({ initial, draft: initial });
            }}
          >
            Editar contacto
          </button>
          {save.isSuccess ? <span role="status">Contacto guardado</span> : null}
        </div>
      )}
      {customer.contact_warnings.map((warning) => (
        <p key={warning} className="mt-2 rounded border border-amber-200 bg-amber-50 p-2 text-amber-950">
          {warning}
        </p>
      ))}
    </div>
  );
}
