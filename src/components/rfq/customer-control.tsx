"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { ActionButton } from "@/components/ui/action-button";
import { Dialog } from "@/components/ui/dialog";
import { AlertBanner } from "@/components/ui/feedback";
import { api } from "@/lib/api-client";
import type { CustomerView, RfqWorkspaceResponse } from "@/lib/types";

export function CustomerControl({ data }: { data: RfqWorkspaceResponse }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [customerId, setCustomerId] = useState("");
  const rfqId = data.rfq.id;
  const current = data.rfq.customer_id;
  const negotiated = data.quote_lines.filter((line) => line.discount_is_manual).length;
  const title = current ? "Cambiar cliente" : "Asignar cliente";

  const customers = useQuery({
    queryKey: ["customers"],
    queryFn: () => api<{ items: CustomerView[] }>("/api/customers"),
    enabled: open,
  });

  const assign = useMutation({
    mutationFn: () =>
      api<RfqWorkspaceResponse>(`/api/rfqs/${rfqId}/customer`, {
        method: "POST",
        body: JSON.stringify({ expected_quote_version: data.quote.version, customer_id: customerId }),
      }),
    onSuccess: async () => {
      setOpen(false);
      setCustomerId("");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] }),
        queryClient.invalidateQueries({ queryKey: ["rfqs"] }),
      ]);
    },
    onError: async (error: Error & { status?: number }) => {
      if (error.status === 409) await queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] });
    },
  });

  const close = useCallback(() => setOpen(false), []);

  if (data.quote.status !== "DRAFT") return null;

  return (
    // Workbench shortcuts listen on window and must not act on the lines behind the dialog.
    <div onKeyDown={(event) => event.stopPropagation()}>
      <ActionButton
        variant={current ? "secondary" : "primary"}
        className={current ? "px-2 py-1 text-xs" : "w-full"}
        onClick={() => {
          assign.reset();
          setOpen(true);
        }}
      >
        {title}
      </ActionButton>
      <Dialog
        open={open}
        title={title}
        description="Se recalcularán los precios de todas las líneas con las condiciones del cliente que elijas."
        onClose={close}
        closeDisabled={assign.isPending}
      >
        <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
          <li>
            {negotiated > 0
              ? `Se quitará el descuento negociado de ${negotiated} ${negotiated === 1 ? "línea" : "líneas"}. Si aplica al nuevo cliente, captúralo de nuevo.`
              : "Los descuentos negociados no pasan de un cliente a otro."}
          </li>
          <li>Tendrás que confirmar otra vez las líneas verdes, el margen, el precio de cobre y la conversión de unidades.</li>
        </ul>
        <label className="mt-4 block text-xs font-medium text-slate-600" htmlFor="assign-customer">
          Cliente
        </label>
        <select
          id="assign-customer"
          className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm"
          value={customerId}
          disabled={assign.isPending}
          onChange={(event) => setCustomerId(event.target.value)}
        >
          <option value="">{customers.isLoading ? "Cargando clientes…" : "Elige un cliente…"}</option>
          {(customers.data?.items ?? [])
            .filter((customer) => customer.id !== current)
            .map((customer) => (
              <option key={customer.id} value={customer.id}>
                {customer.commercial_name}
              </option>
            ))}
        </select>
        <div className="mt-3 space-y-3">
          {customers.error ? <AlertBanner>{(customers.error as Error).message}</AlertBanner> : null}
          {assign.error ? (
            <AlertBanner>{(assign.error as Error).message || "No se pudo asignar el cliente. Reintenta."}</AlertBanner>
          ) : null}
          <ActionButton
            className="w-full"
            disabled={!customerId}
            busy={assign.isPending}
            busyLabel="Recalculando precios…"
            onClick={() => assign.mutate()}
          >
            {title} y recalcular precios
          </ActionButton>
        </div>
      </Dialog>
    </div>
  );
}
