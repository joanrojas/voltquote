"use client";

import { ActionButton } from "@/components/ui/action-button";
import { Drawer } from "@/components/ui/drawer";
import { AlertBanner } from "@/components/ui/feedback";
import { MoneyCell } from "@/components/ui/money-cell";
import { StatusBadge } from "@/components/ui/status-badge";
import { requiresNomDisclaimer } from "@/lib/exception-review";
import { isNotCarriedLine, NOT_IN_CATALOG_LABEL, UNREAD_LINE_LABEL } from "@/lib/not-carried";
import { formatPct } from "@/lib/money";
import { plainSpanish } from "@/lib/plain-copy";
import type { WorkspaceQuoteLine } from "@/lib/types";
import { seriesMountCue } from "./workbench-utils";

export interface CatalogHit {
  erp_sku_id: string;
  raw_description: string;
  erp_code: string;
  canonical_brand: string;
  list_price: number | null;
  currency?: "MXN" | "USD";
  qty_available_total: number;
}

export function MatchDrawer({
  open,
  line,
  tab,
  catalogQ,
  catalogBusy,
  catalogError,
  catalogItems,
  patchBusy,
  onClose,
  onTab,
  onCatalogQ,
  onSelectSku,
  onConfirmNom,
  onPorCotizar,
  onNotCarried,
  onRestore,
  onDiscard,
}: {
  open: boolean;
  line: WorkspaceQuoteLine | null;
  tab: "equivalents" | "catalog";
  catalogQ: string;
  catalogBusy: boolean;
  catalogError: string | null;
  catalogItems: CatalogHit[];
  patchBusy: boolean;
  onClose: () => void;
  onTab: (tab: "equivalents" | "catalog") => void;
  onCatalogQ: (value: string) => void;
  onSelectSku: (skuId: string, matchType: "EXACT" | "EQUIVALENT" | "MANUAL") => void;
  onConfirmNom: () => void;
  onPorCotizar: () => void;
  onNotCarried: () => void;
  onRestore: () => void;
  onDiscard: () => void;
}) {
  if (!line) return null;
  const cue = seriesMountCue(line);

  return (
    <Drawer open={open} title="Equivalentes y existencia" onClose={onClose}>
      <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
        Equivalente o cambio de marca — no garantiza NOM-001-SEDE / UVIE ni compatibilidad física de
        montaje. Verifica serie y barra colectora antes de cotizar.
      </p>

      <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
        <p className="text-[11px] uppercase tracking-wide text-slate-500">SKU actual</p>
        <p className="mt-1 font-medium">
          {line.sku
            ? `${line.sku.erp_code} · ${line.sku.canonical_brand}`
            : line.unmatched_kind === "UNREAD"
              ? UNREAD_LINE_LABEL
              : NOT_IN_CATALOG_LABEL}
        </p>
        <p className="text-xs text-slate-600">{line.sku?.raw_description ?? line.raw_text}</p>
        {cue ? <p className="mt-1 text-xs text-slate-700">Serie / montaje: {plainSpanish(cue)}</p> : null}
        {line.mount_compatible === false ? (
          <p className="mt-2 text-xs font-medium text-rose-800">Montaje incompatible con la serie solicitada.</p>
        ) : line.mount_compatible === true ? (
          <p className="mt-2 text-xs text-emerald-800">Montaje compatible según catálogo.</p>
        ) : null}
        {line.mount_warning ? (
          <p className="mt-2 rounded bg-rose-100 px-2 py-1 text-xs font-medium text-rose-800">{line.mount_warning}</p>
        ) : null}
      </div>

      <div className="mt-3 flex gap-2">
        <ActionButton
          variant={tab === "equivalents" ? "selected" : "secondary"}
          className="px-2 py-1 text-xs"
          onClick={() => onTab("equivalents")}
        >
          Opciones sugeridas
        </ActionButton>
        <ActionButton
          variant={tab === "catalog" ? "selected" : "secondary"}
          className="px-2 py-1 text-xs"
          onClick={() => onTab("catalog")}
        >
          Buscar en Catálogo
        </ActionButton>
      </div>

      {tab === "equivalents" ? (
        <ul className="mt-3 space-y-2 text-sm">
          {line.sku ? (
            <li className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
              <StatusBadge tone="green">Opción actual</StatusBadge>
              <p className="mt-1 font-medium">
                {line.sku.erp_code} · {line.sku.raw_description}
              </p>
            </li>
          ) : null}
          {line.candidate_alternatives.map((alt) => (
            <li key={alt.erp_sku_id} className="rounded-lg border border-slate-200 p-3">
              <p className="font-medium">
                {alt.erp_code ?? alt.erp_sku_id} · {alt.canonical_brand ?? ""}
              </p>
              <p className="text-xs text-slate-600">{alt.raw_description}</p>
              <p className="mt-1 text-xs text-slate-500">{plainSpanish(alt.reason)}</p>
              <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-700">
                <MoneyCell amount={alt.unit_net_price ?? null} />
                <span className="vq-tabular">Existencia {alt.qty_available_total ?? "—"}</span>
                <span className="vq-tabular">
                  Margen {alt.line_margin_pct != null ? formatPct(alt.line_margin_pct) : "—"}
                </span>
              </p>
              <ActionButton
                variant="ghost"
                className="mt-1 px-0 py-0 text-sm"
                disabled={patchBusy}
                onClick={() =>
                  onSelectSku(
                    alt.erp_sku_id,
                    alt.erp_sku_id === line.ai_original_sku_id ? "EXACT" : "EQUIVALENT",
                  )
                }
              >
                Usar este SKU
              </ActionButton>
            </li>
          ))}
        </ul>
      ) : (
        <div className="mt-3">
          <input
            className="w-full rounded-lg border border-slate-300 px-2 py-2 text-sm"
            placeholder="Buscar SKU, número de parte o descripción"
            value={catalogQ}
            onChange={(event) => onCatalogQ(event.target.value)}
          />
          {catalogBusy ? (
            <p className="mt-2 text-sm text-slate-600">Buscando en el catálogo…</p>
          ) : catalogError ? (
            <div className="mt-2">
              <AlertBanner>{catalogError}</AlertBanner>
            </div>
          ) : catalogItems.length === 0 ? (
            <p className="mt-2 text-sm text-slate-600">
              No hay SKUs para “{catalogQ.trim() || "esta búsqueda"}”. Prueba código, número de parte o descripción.
            </p>
          ) : (
            <ul className="mt-2 space-y-2 text-sm">
              {catalogItems.map((item) => (
                <li key={item.erp_sku_id} className="rounded-lg border border-slate-200 p-3">
                  <p className="font-medium">
                    {item.erp_code} · {item.raw_description} · {item.canonical_brand}
                  </p>
                  <p className="mt-1 flex items-center gap-2 text-xs text-slate-500">
                    <MoneyCell amount={item.list_price} currency={item.currency ?? "MXN"} />
                    <span className="vq-tabular">Existencia {item.qty_available_total}</span>
                  </p>
                  <ActionButton
                    variant="ghost"
                    className="mt-1 px-0 py-0 text-sm"
                    disabled={patchBusy}
                    onClick={() => onSelectSku(item.erp_sku_id, "MANUAL")}
                  >
                    Seleccionar
                  </ActionButton>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {requiresNomDisclaimer(line) ? (
        <ActionButton variant="primary" className="mt-4 w-full" disabled={patchBusy} onClick={onConfirmNom}>
          Confirmar equivalente y aviso NOM-001-SEDE
        </ActionButton>
      ) : null}
      {line.unmatched_kind === "NOT_IN_CATALOG" && !line.matched_sku_id && !isNotCarriedLine(line) ? (
        <ActionButton variant="primary" className="mt-4 w-full" disabled={patchBusy} onClick={onNotCarried}>
          No lo manejamos
        </ActionButton>
      ) : null}
      {line.status_override === "ACTIVE" && !isNotCarriedLine(line) ? (
        <ActionButton variant="secondary" className="mt-2 w-full" disabled={patchBusy} onClick={onPorCotizar}>
          Marcar como Por Cotizar / Pendiente
        </ActionButton>
      ) : (
        <ActionButton variant="secondary" className="mt-2 w-full" disabled={patchBusy} onClick={onRestore}>
          Restaurar línea
        </ActionButton>
      )}
      {line.status_override !== "DISCARDED" ? (
        <ActionButton variant="secondary" className="mt-2 w-full" disabled={patchBusy} onClick={onDiscard}>
          Descartar línea
        </ActionButton>
      ) : null}
    </Drawer>
  );
}
