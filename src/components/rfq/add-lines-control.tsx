"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CatalogHit } from "@/components/rfq/match-drawer";
import { ActionButton } from "@/components/ui/action-button";
import { Dialog } from "@/components/ui/dialog";
import { AlertBanner } from "@/components/ui/feedback";
import { MoneyCell } from "@/components/ui/money-cell";
import { api, newIdempotencyKey } from "@/lib/api-client";
import type { RfqWorkspaceResponse } from "@/lib/types";

type Hit = CatalogHit & { selling_uom: string; allowed_uoms: string[] };
type NewLines =
  | { source: "TEXT"; text: string }
  | { source: "CATALOG"; erp_sku_id: string; quantity: number; uom: string };

export function AddLinesControl({
  data,
  primary = false,
  onAdded,
}: {
  data: RfqWorkspaceResponse;
  primary?: boolean;
  onAdded: (firstLineId: string | null) => void;
}) {
  const queryClient = useQueryClient();
  const rfqId = data.rfq.id;
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<NewLines["source"]>("TEXT");
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Hit | null>(null);
  const [quantity, setQuantity] = useState("1");
  const [uom, setUom] = useState("");
  // Kept while the same lines are retried, so a lost response never adds them twice.
  const attempt = useRef<{ content: string; key: string } | null>(null);

  useEffect(() => {
    const handle = window.setTimeout(() => setQuery(search.trim()), 200);
    return () => window.clearTimeout(handle);
  }, [search]);

  const catalog = useQuery({
    queryKey: ["catalog", query],
    queryFn: () => api<{ items: Hit[] }>(`/api/catalog/search?q=${encodeURIComponent(query)}`),
    enabled: open && source === "CATALOG" && query.length > 0,
  });
  const searching = search.trim().length > 0 && (catalog.isFetching || search.trim() !== query);

  const add = useMutation({
    mutationFn: (lines: NewLines) => {
      const content = JSON.stringify(lines);
      if (attempt.current?.content !== content) attempt.current = { content, key: newIdempotencyKey() };
      return api<RfqWorkspaceResponse>(`/api/rfqs/${rfqId}/lines`, {
        method: "POST",
        headers: { "Idempotency-Key": attempt.current.key },
        body: JSON.stringify({ expected_quote_version: data.quote.version, ...lines }),
      });
    },
    onSuccess: async (workspace) => {
      const known = new Set(data.quote_lines.map((line) => line.id));
      attempt.current = null;
      setOpen(false);
      setText("");
      setSearch("");
      setPicked(null);
      setQuantity("1");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] }),
        queryClient.invalidateQueries({ queryKey: ["rfqs"] }),
      ]);
      onAdded(workspace.quote_lines.find((line) => !known.has(line.id))?.id ?? null);
    },
    onError: async (error: Error & { status?: number }) => {
      if (error.status === 409) await queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] });
    },
  });

  const close = useCallback(() => setOpen(false), []);

  if (data.quote.status !== "DRAFT") return null;

  const amount = Number(quantity);
  const validQuantity = quantity.trim() !== "" && Number.isFinite(amount) && amount > 0;

  return (
    // Workbench shortcuts listen on window and must not act on the lines behind the dialog.
    <div onKeyDown={(event) => event.stopPropagation()}>
      <ActionButton
        variant={primary ? "primary" : "secondary"}
        className={primary ? "w-full" : ""}
        onClick={() => {
          add.reset();
          setOpen(true);
        }}
      >
        Agregar partidas
      </ActionButton>
      <Dialog
        open={open}
        title="Agregar partidas"
        description="Se cotizan con las condiciones del cliente y pasan por las mismas revisiones que las demás."
        onClose={close}
        closeDisabled={add.isPending}
      >
        <div className="flex gap-2">
          <ActionButton
            variant={source === "TEXT" ? "selected" : "secondary"}
            className="px-2 py-1 text-xs"
            aria-pressed={source === "TEXT"}
            onClick={() => setSource("TEXT")}
          >
            Escribir o pegar
          </ActionButton>
          <ActionButton
            variant={source === "CATALOG" ? "selected" : "secondary"}
            className="px-2 py-1 text-xs"
            aria-pressed={source === "CATALOG"}
            onClick={() => setSource("CATALOG")}
          >
            Buscar en catálogo
          </ActionButton>
        </div>

        {source === "TEXT" ? (
          <label className="mt-3 block text-xs font-medium text-slate-600">
            Partidas, una por renglón
            <textarea
              className="mt-1 h-28 w-full rounded-lg border border-slate-300 p-2 text-sm"
              placeholder={"2 contactos duplex Leviton\n100 m cable THW 12 negro"}
              value={text}
              disabled={add.isPending}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
        ) : picked ? (
          <div className="mt-3 space-y-3 text-sm">
            <p className="font-medium">
              {picked.erp_code} · {picked.raw_description} · {picked.canonical_brand}
            </p>
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-xs font-medium text-slate-600">
                Cantidad
                <input
                  className="vq-tabular mt-1 block w-28 rounded-lg border border-slate-300 p-2 text-sm"
                  type="number"
                  min={0.01}
                  step="any"
                  value={quantity}
                  disabled={add.isPending}
                  onChange={(event) => setQuantity(event.target.value)}
                />
              </label>
              <label className="text-xs font-medium text-slate-600">
                Unidad
                <select
                  className="mt-1 block rounded-lg border border-slate-300 p-2 text-sm"
                  value={uom}
                  disabled={add.isPending}
                  onChange={(event) => setUom(event.target.value)}
                >
                  {picked.allowed_uoms.map((option) => (
                    <option key={option}>{option}</option>
                  ))}
                </select>
              </label>
              <ActionButton variant="ghost" className="text-sm" disabled={add.isPending} onClick={() => setPicked(null)}>
                Elegir otro
              </ActionButton>
            </div>
          </div>
        ) : (
          <div className="mt-3">
            <input
              className="w-full rounded-lg border border-slate-300 px-2 py-2 text-sm"
              aria-label="Buscar SKU para agregar"
              placeholder="Buscar SKU, número de parte o descripción"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            {searching ? (
              <p className="mt-2 text-sm text-slate-600">Buscando en el catálogo…</p>
            ) : catalog.error ? (
              <div className="mt-2">
                <AlertBanner>{(catalog.error as Error).message}</AlertBanner>
              </div>
            ) : query && catalog.data?.items.length === 0 ? (
              <p className="mt-2 text-sm text-slate-600">No hay SKUs para “{query}”. Prueba código, número de parte o descripción.</p>
            ) : query ? (
              <ul className="mt-2 max-h-64 space-y-2 overflow-auto text-sm">
                {(catalog.data?.items ?? []).map((item) => (
                  <li key={item.erp_sku_id} className="rounded-lg border border-slate-200 p-2">
                    <p className="font-medium">
                      {item.erp_code} · {item.raw_description} · {item.canonical_brand}
                    </p>
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <MoneyCell amount={item.list_price} currency={item.currency ?? "MXN"} />
                      <span className="vq-tabular">Existencia {item.qty_available_total}</span>
                      <ActionButton
                        variant="ghost"
                        className="px-0 py-0 text-sm"
                        disabled={item.list_price === null}
                        onClick={() => {
                          setPicked(item);
                          setUom(item.selling_uom);
                        }}
                      >
                        {item.list_price === null ? "Sin precio" : "Elegir"}
                      </ActionButton>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        )}

        <div className="mt-4 space-y-3">
          {add.error ? (
            <AlertBanner>{(add.error as Error).message || "No se pudieron agregar las partidas. Reintenta."}</AlertBanner>
          ) : null}
          <ActionButton
            className="w-full"
            busy={add.isPending}
            busyLabel="Cotizando…"
            disabled={source === "TEXT" ? !text.trim() : !picked || !validQuantity}
            onClick={() => {
              if (source === "TEXT") add.mutate({ source, text });
              else if (picked) add.mutate({ source, erp_sku_id: picked.erp_sku_id, quantity: amount, uom });
            }}
          >
            Agregar a la cotización
          </ActionButton>
        </div>
      </Dialog>
    </div>
  );
}
