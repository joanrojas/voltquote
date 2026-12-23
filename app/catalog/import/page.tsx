"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { api, newIdempotencyKey } from "@/lib/api-client";
import {
  CATALOG_CURRENCIES,
  CATALOG_FIELDS,
  CATALOG_UOMS,
  catalogFieldLabel,
  type CatalogFieldKey,
  type CatalogImportPreview,
  type CatalogImportSummary,
  type CatalogIssue,
  type CatalogMapping,
} from "@/lib/catalog-fields";

const FIXED_PREFIX = "fijo:";
const FIXED_OPTIONS: Partial<Record<CatalogFieldKey, ReadonlyArray<{ value: string; label: string }>>> = {
  currency: CATALOG_CURRENCIES,
  selling_uom: CATALOG_UOMS,
};
const MAX_SHOWN_ISSUES = 50;

function uploadForm(file: File, mapping: CatalogMapping | null): FormData {
  const form = new FormData();
  form.append("file", file);
  if (mapping) form.append("mapping", JSON.stringify(mapping));
  return form;
}

function selectedValue(mapping: CatalogMapping, key: CatalogFieldKey): string {
  const column = mapping.columns[key];
  if (column) return `col:${column}`;
  if (key === "currency" && mapping.currency) return FIXED_PREFIX + mapping.currency;
  if (key === "selling_uom" && mapping.selling_uom) return FIXED_PREFIX + mapping.selling_uom;
  return "";
}

function withSelection(mapping: CatalogMapping, key: CatalogFieldKey, value: string): CatalogMapping {
  const next = { ...mapping, columns: { ...mapping.columns } };
  delete next.columns[key];
  if (key === "currency") delete next.currency;
  if (key === "selling_uom") delete next.selling_uom;
  if (value.startsWith("col:")) next.columns[key] = value.slice(4);
  else if (value && (key === "currency" || key === "selling_uom")) {
    Object.assign(next, { [key]: value.slice(FIXED_PREFIX.length) });
  }
  return next;
}

export default function CatalogImportPage() {
  const [file, setFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [preview, setPreview] = useState<CatalogImportPreview | null>(null);
  const [mapping, setMapping] = useState<CatalogMapping>({ columns: {} });
  const [mappingChanged, setMappingChanged] = useState(false);
  const [summary, setSummary] = useState<CatalogImportSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One key per reviewed file: retrying after a lost response does not import twice.
  const importKey = useRef("");

  async function runPreview(next: File, choice: CatalogMapping | null) {
    setBusy(true);
    setError(null);
    setSummary(null);
    if (!choice) setPreview(null);
    setFile(next);
    try {
      if (next.size > 5 * 1024 * 1024) {
        throw new Error("El archivo excede el límite de 5 MB");
      }
      const result = await api<CatalogImportPreview>("/api/catalog/import/preview", {
        method: "POST",
        body: uploadForm(next, choice),
      });
      setPreview(result);
      setMapping(result.mapping);
      setMappingChanged(false);
      importKey.current = newIdempotencyKey();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo leer el catálogo");
    } finally {
      setBusy(false);
    }
  }

  async function commitImport() {
    if (!file || !preview) return;
    setBusy(true);
    setError(null);
    try {
      // A recognized format is not a choice to remember, so it goes without mapping.
      const choice = preview.mapping_source === "RECOGNIZED" ? null : mapping;
      const result = await api<CatalogImportSummary>("/api/catalog/import/commit", {
        method: "POST",
        headers: { "Idempotency-Key": importKey.current },
        body: uploadForm(file, choice),
      });
      setSummary(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo importar el catálogo");
    } finally {
      setBusy(false);
    }
  }

  const missing = CATALOG_FIELDS.filter((field) => field.required && !selectedValue(mapping, field.key));
  const mustReview = Boolean(preview && (preview.needs_mapping || mappingChanged));

  return (
    <main className="mx-auto max-w-5xl space-y-4 px-4 py-6">
      <div className="flex items-center justify-between">
        <div>
          <Link href="/" className="text-sm text-copper-600 underline">
            Bandeja
          </Link>
          <h2 className="text-2xl font-semibold">Cargar catálogo</h2>
          <p className="text-sm text-slate-500">
            Sube tu lista de productos en Excel (.xlsx), CSV o el .txt de Microsip. VoltQuote solo lee el archivo: no
            cambia nada en tu ERP.
          </p>
        </div>
        <a
          className="rounded border border-slate-300 bg-white px-3 py-2 text-sm"
          href="/api/catalog/import/template"
        >
          Descargar plantilla de ejemplo
        </a>
      </div>

      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <p className="text-xs uppercase tracking-wide text-slate-500">Paso 1</p>
        <h3 className="font-semibold">Sube tu archivo</h3>
        <label
          className={`mt-3 flex h-32 cursor-pointer items-center justify-center rounded-lg border-2 border-dashed text-sm ${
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
            const next = e.dataTransfer.files[0];
            if (next && !busy) void runPreview(next, null);
          }}
        >
          <input
            type="file"
            className="hidden"
            accept=".xlsx,.csv,.txt"
            disabled={busy}
            onChange={(e) => {
              const next = e.target.files?.[0];
              // Clearing the input lets the user pick the same corrected file again.
              e.target.value = "";
              if (next) void runPreview(next, null);
            }}
          />
          {file ? file.name : "Arrastra tu archivo aquí o haz clic para elegirlo"}
        </label>
        <p className="mt-2 text-xs text-slate-500">Tamaño máximo: 5 MB.</p>
      </section>

      {preview ? (
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs uppercase tracking-wide text-slate-500">Paso 2</p>
          <h3 className="font-semibold">Revisa las columnas</h3>
          <p
            className={`mt-1 text-sm ${preview.needs_mapping ? "text-amber-900" : "text-slate-600"}`}
            data-testid="mapping-status"
          >
            {mappingStatus(preview)}
          </p>

          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {CATALOG_FIELDS.map((field) => {
              const value = selectedValue(mapping, field.key);
              return (
                <label key={field.key} className="block text-sm">
                  <span className="font-medium">
                    {field.label}
                    {field.required ? <span className="text-rose-700"> (obligatorio)</span> : null}
                  </span>
                  {field.hint ? <span className="ml-1 text-xs text-slate-500">{field.hint}</span> : null}
                  <select
                    className={`mt-1 w-full rounded border bg-white px-2 py-1.5 ${
                      field.required && !value ? "border-amber-500" : "border-slate-300"
                    }`}
                    value={value}
                    disabled={busy}
                    data-testid={`map-${field.key}`}
                    onChange={(e) => {
                      setMapping(withSelection(mapping, field.key, e.target.value));
                      setMappingChanged(true);
                      setSummary(null);
                    }}
                  >
                    <option value="">{field.required ? "Elige una columna" : "Mi archivo no lo trae"}</option>
                    {preview.detected_columns.map((column) => (
                      <option key={column} value={`col:${column}`}>
                        {column}
                      </option>
                    ))}
                    {(FIXED_OPTIONS[field.key] ?? []).map((option) => (
                      <option key={option.value} value={FIXED_PREFIX + option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
              );
            })}
          </div>

          {mustReview ? (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <button
                className="rounded bg-ink-950 px-3 py-2 text-sm text-white disabled:opacity-40"
                disabled={busy || missing.length > 0}
                onClick={() => file && void runPreview(file, mapping)}
              >
                Revisar con estas columnas
              </button>
              {missing.length > 0 ? (
                <p className="text-sm text-amber-900">
                  Falta elegir: {missing.map((field) => catalogFieldLabel(field.key)).join(", ")}.
                </p>
              ) : null}
            </div>
          ) : null}

          {preview.sample_rows.length > 0 ? (
            <SampleTable
              title="Primeras filas de tu archivo"
              headers={preview.detected_columns}
              rows={preview.sample_rows.map((row) => preview.detected_columns.map((column) => row[column] ?? ""))}
            />
          ) : null}
          {!mustReview && preview.interpreted_rows.length > 0 ? (
            <SampleTable
              title="Así se van a guardar"
              headers={["SKU", "Descripción", "Marca", "Precio de lista", "Unidad", "Piezas por caja"]}
              rows={preview.interpreted_rows.map((row) => [
                row.erp_sku_id,
                row.raw_description,
                row.brand_raw,
                row.list_price === null
                  ? "Sin precio"
                  : `${row.list_price.toLocaleString("es-MX", { maximumFractionDigits: 6 })} ${row.currency ?? ""}`,
                row.selling_uom,
                row.pack_size == null ? "Sin dato" : String(row.pack_size),
              ])}
            />
          ) : null}
        </section>
      ) : null}

      {preview && !mustReview ? (
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs uppercase tracking-wide text-slate-500">Paso 3</p>
          <h3 className="font-semibold">Importa los productos</h3>
          <p className="mt-1 text-sm text-slate-600">
            {preview.valid_rows} productos listos: {preview.diff_summary.new_skus} nuevos,{" "}
            {preview.diff_summary.updated_skus} con cambios en descripción o unidad y{" "}
            {preview.diff_summary.unchanged_skus} que ya tenías.
          </p>
          <p className="mt-1 text-sm text-slate-600">
            Si el precio de un producto no cambió, conservamos la fecha de precio que ya tenía.
          </p>
          {preview.notices.map((notice) => (
            <p key={notice} className="mt-2 rounded border border-amber-200 bg-amber-50 p-2 text-sm text-amber-950">
              {notice}
            </p>
          ))}
          <IssueList
            title={`${preview.error_rows} filas no se van a importar`}
            issues={preview.errors}
            total={preview.error_rows}
            className="text-rose-800"
          />
          <IssueList
            title={`${preview.warning_rows} avisos por revisar`}
            issues={preview.warnings}
            total={preview.warning_rows}
            className="text-amber-900"
          />
          {preview.error_rows === 0 && preview.warning_rows === 0 ? (
            <p className="mt-3 text-sm text-emerald-800">Todas las filas están bien.</p>
          ) : null}
          <button
            className="mt-3 rounded bg-ink-950 px-3 py-2 text-sm text-white disabled:opacity-40"
            disabled={busy || preview.valid_rows === 0 || summary !== null}
            onClick={() => void commitImport()}
          >
            Importar al catálogo
          </button>
        </section>
      ) : null}

      {busy ? <p className="text-sm text-slate-500">Procesando…</p> : null}
      {summary ? (
        <p className="rounded border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900" role="status">
          {summary.message} Ya puedes buscarlos y usarlos en cotizaciones nuevas.
        </p>
      ) : null}
      {error ? (
        <p className="text-sm text-rose-700" role="alert">
          {error}
        </p>
      ) : null}
    </main>
  );
}

function mappingStatus(preview: CatalogImportPreview): string {
  if (preview.needs_mapping) {
    return "No reconocimos todas las columnas de tu archivo. Dinos cuál corresponde a cada dato.";
  }
  if (preview.mapping_source === "SAVED") return "Usamos las columnas que elegiste la última vez con este formato.";
  if (preview.mapping_source === "MANUAL") return "Usamos las columnas que elegiste.";
  return preview.format_label
    ? `Reconocimos un archivo de ${preview.format_label}.`
    : "Reconocimos las columnas de tu archivo.";
}

function SampleTable({ title, headers, rows }: { title: string; headers: string[]; rows: string[][] }) {
  return (
    <div className="mt-4 overflow-x-auto">
      <p className="mb-2 text-sm font-medium">{title}</p>
      <table className="min-w-full text-left text-xs">
        <thead className="bg-slate-50 text-slate-500">
          <tr>
            {headers.map((header) => (
              <th key={header} className="px-2 py-2">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, idx) => (
            <tr key={idx} className="border-t">
              {row.map((value, col) => (
                <td key={col} className="px-2 py-2">
                  {value}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function IssueList({
  title,
  issues,
  total,
  className,
}: {
  title: string;
  issues: CatalogIssue[];
  total: number;
  className: string;
}) {
  if (issues.length === 0) return null;
  const shown = issues.slice(0, MAX_SHOWN_ISSUES);
  return (
    <div className={`mt-3 text-sm ${className}`}>
      <p className="font-medium">{title}</p>
      <ul className="mt-1 space-y-1">
        {shown.map((issue, idx) => (
          <li key={idx}>
            {[issue.row_number ? `Fila ${issue.row_number}` : null, issue.erp_sku_id ? `SKU ${issue.erp_sku_id}` : null]
              .filter(Boolean)
              .join(", ")}
            : {issue.message}
          </li>
        ))}
      </ul>
      {total > shown.length ? <p className="mt-1">Y {total - shown.length} más.</p> : null}
    </div>
  );
}
