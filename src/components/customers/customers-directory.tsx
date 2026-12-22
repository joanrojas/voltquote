"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api-client";
import type { WithContactWarnings } from "@/lib/customer-service";
import type { CustomerView } from "@/lib/types";

const TERMS_LABEL: Record<string, string> = {
  CONTADO: "Contado",
  CREDITO_15D: "Crédito 15 días",
  CREDITO_30D: "Crédito 30 días",
  EN_REVISION: "En revisión",
};

export function CustomersDirectory() {
  const queryClient = useQueryClient();
  const [q, setQ] = useState("");
  const [name, setName] = useState("");
  const [rfc, setRfc] = useState("");
  const [terms, setTerms] = useState("CONTADO");
  const [discount, setDiscount] = useState("4");
  const [contact, setContact] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const customers = useQuery({
    queryKey: ["customers", q],
    queryFn: () => api<{ items: CustomerView[] }>(q.trim() ? `/api/customers?q=${encodeURIComponent(q.trim())}` : "/api/customers"),
  });

  const create = useMutation({
    mutationFn: () =>
      api<WithContactWarnings<CustomerView>>("/api/customers", {
        method: "POST",
        body: JSON.stringify({
          commercial_name: name,
          rfc: rfc || null,
          commercial_terms: terms,
          default_discount_pct: Number(discount),
          contact_name: contact || null,
          whatsapp_phone: phone || null,
          email: email || null,
        }),
      }),
    onSuccess: async (created) => {
      setNotice(`Comprador ${created.commercial_name} guardado`);
      setName("");
      setRfc("");
      setContact("");
      setPhone("");
      setEmail("");
      await queryClient.invalidateQueries({ queryKey: ["customers"] });
    },
    onError: (error: Error) => setNotice(error.message || "No se pudo guardar el comprador"),
  });

  return (
    <main className="mx-auto grid max-w-[1200px] gap-4 px-4 py-5 lg:grid-cols-[320px_1fr]">
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="text-lg font-semibold">Nuevo comprador</h2>
        <p className="mt-1 text-sm text-slate-600">
          El RFC es metadato comercial. El descuento se valida contra el techo de la lista de precios.
        </p>
        <input
          className="mt-3 w-full rounded border px-2 py-1 text-sm"
          placeholder="Nombre comercial"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <input
          className="mt-2 w-full rounded border px-2 py-1 text-sm"
          placeholder="RFC (opcional)"
          value={rfc}
          onChange={(e) => setRfc(e.target.value)}
        />
        <select className="mt-2 w-full rounded border px-2 py-1 text-sm" value={terms} onChange={(e) => setTerms(e.target.value)}>
          <option value="CONTADO">Contado</option>
          <option value="CREDITO_15D">Crédito 15 días</option>
          <option value="CREDITO_30D">Crédito 30 días</option>
          <option value="EN_REVISION">En revisión</option>
        </select>
        <input
          className="mt-2 w-full rounded border px-2 py-1 text-sm"
          placeholder="Descuento predeterminado %"
          value={discount}
          onChange={(e) => setDiscount(e.target.value)}
        />
        <input
          className="mt-2 w-full rounded border px-2 py-1 text-sm"
          placeholder="Contacto (opcional)"
          value={contact}
          onChange={(e) => setContact(e.target.value)}
        />
        <input
          className="mt-2 w-full rounded border px-2 py-1 text-sm"
          placeholder="WhatsApp (opcional)"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
        <input
          className="mt-2 w-full rounded border px-2 py-1 text-sm"
          type="email"
          placeholder="Correo (opcional)"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <p className="mt-1 text-xs text-slate-500">
          Las cotizaciones que lleguen de este WhatsApp o correo se asignarán a este comprador.
        </p>
        <button
          className="mt-3 w-full rounded bg-ink-950 px-3 py-2 text-sm text-white disabled:opacity-50"
          disabled={!name.trim() || create.isPending}
          onClick={() => create.mutate()}
        >
          {create.isPending ? "Guardando…" : "Guardar comprador"}
        </button>
        {notice ? <p className="mt-2 text-sm text-slate-700">{notice}</p> : null}
        {create.data?.contact_warnings.map((warning) => (
          <p key={warning} className="mt-2 rounded border border-amber-200 bg-amber-50 p-2 text-sm text-amber-950">
            {warning}
          </p>
        ))}
        {create.error ? <p className="mt-2 text-sm text-rose-700">{(create.error as Error).message}</p> : null}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div>
            <h2 className="text-lg font-semibold">Compradores</h2>
            <p className="text-sm text-slate-500">Directorio aislado por distribuidor</p>
          </div>
          <Link href="/" className="text-sm text-copper-700 underline">
            Volver a la bandeja
          </Link>
        </div>
        <div className="px-4 py-3">
          <input
            className="w-full rounded border px-2 py-1 text-sm"
            placeholder="Buscar comprador"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        {customers.error ? <p className="px-4 text-sm text-rose-700">{(customers.error as Error).message}</p> : null}
        <ul className="divide-y divide-slate-100">
          {customers.isLoading ? (
            <li className="px-4 py-6 text-sm text-slate-500">Cargando compradores…</li>
          ) : (customers.data?.items ?? []).length === 0 ? (
            <li className="px-4 py-6 text-sm text-slate-500">No hay compradores. Crea el primero a la izquierda.</li>
          ) : (
            (customers.data?.items ?? []).map((customer) => (
              <li key={customer.id} className="px-4 py-3">
                <Link href={`/clientes/${customer.id}`} className="font-medium text-copper-700 underline">
                  {customer.commercial_name}
                </Link>
                <div className="text-xs text-slate-500">
                  {TERMS_LABEL[customer.commercial_terms] ?? customer.commercial_terms} · Desc. {customer.default_discount_pct}%
                  · Tope {customer.discount_ceiling_pct}%
                  {customer.rfc ? ` · RFC ${customer.rfc}` : ""}
                </div>
              </li>
            ))
          )}
        </ul>
      </section>
    </main>
  );
}
