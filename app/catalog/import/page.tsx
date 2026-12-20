"use client";

import Link from "next/link";
import { useState } from "react";
import { newIdempotencyKey } from "@/lib/api-client";

interface ColumnMapping {
  canonical: string;
  label: string;
  source: string | null;
  detected: boolean;
}

interface PreviewResponse {
  filename: string;
  preset: string;
  erp_type: string;
  detected_encoding: string;
  detected_delimiter: string;
  detected_columns: string[];
  column_mapping: ColumnMapping[];
  sample_rows: Array<Record<string, string>>;
  total_rows: number;
  valid_rows: number;
  error_rows: number;
  warning_rows: number;
  errors: Array<{ row_number: number; column: string; error_code: string; message: string }>;
  warnings: Array<{ row_number: number; column: string; error_code: string; message: string }>;
  diff_summary: { new_skus: number; updated_skus: number; unchanged_skus: number };
}

interface ImportSummary {
  skus_created: number;
  skus_updated: number;
  errors_omitted: number;
  message: string;
}

export default function CatalogImportPage() {
  const [file, setFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function runPreview(next: File) {
    setBusy(true);
    setError(null);
    setSummary(null);
    setPreview(null);
    setFile(next);
    try {
      if (next.size > 5 * 1024 * 1024) {
        throw new Error("El archivo excede el límite de 5 MB");
      }
      const form = new FormData();
      form.append("file", next);
      const response = await fetch("/api/catalog/import/preview", { method: "POST", body: form });
      const payload = (await response.json().catch(() => null)) as
        | (PreviewResponse & { error?: { message?: string } })
        | null;
      if (!response.ok) {
        throw new Error(payload?.error?.message ?? "No se pudo leer el catálogo");
      }
      setPreview(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo leer el catálogo");
    } finally {
      setBusy(false);
    }
  }

  async function commitImport() {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const response = await fetch("/api/catalog/import/commit", {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey() },
        body: form,
      });
      const payload = (await response.json().catch(() => null)) as
        | (ImportSummary & { error?: { message?: string } })
        | null;
      if (!response.ok) {
        throw new Error(payload?.error?.message ?? "No se pudo importar el catálogo");
      }
      setSummary(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo importar el catálogo");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-5xl space-y-4 px-4 py-6">
      <div className="flex items-center justify-between">
        <div>
          <Link href="/" className="text-sm text-copper-600 underline">
            Bandeja
          </Link>
          <h2 className="text-2xl font-semibold">Cargar catálogo</h2>
          <p className="text-sm text-slate-500">
            Importación guiada en 2 minutos. CSV, Excel .xlsx o Microsip .txt. Lectura de solo lectura: VoltQuote
            no escribe al ERP.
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
        <h3 className="font-semibold">Sube el archivo del ERP</h3>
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
            if (next) void runPreview(next);
          }}
        >
          <input
            type="file"
            className="hidden"
            accept=".xlsx,.csv,.txt"
            onChange={(e) => {
              const next = e.target.files?.[0];
              if (next) void runPreview(next);
            }}
          />
          {file ? file.name : "Arrastra .xlsx, .csv o Microsip .txt, o haz clic para elegir"}
        </label>
        <p className="mt-2 text-xs text-slate-500">Tamaño máximo: 5 MB.</p>
      </section>

      {preview ? (
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs uppercase tracking-wide text-slate-500">Paso 2</p>
          <h3 className="font-semibold">Mapeo de columnas y validación</h3>
          <p className="mt-1 text-sm text-slate-600">
            Preset {preview.preset} · {preview.erp_type} · {preview.detected_encoding} ·{" "}
            {preview.detected_delimiter} · {preview.valid_rows} filas válidas
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-2 py-2">Campo VoltQuote</th>
                  <th className="px-2 py-2">Columna detectada</th>
                  <th className="px-2 py-2">Estado</th>
                </tr>
              </thead>
              <tbody>
                {preview.column_mapping.map((col) => (
                  <tr key={col.canonical} className="border-t">
                    <td className="px-2 py-2">{col.label}</td>
                    <td className="px-2 py-2">{col.source ?? "—"}</td>
                    <td className="px-2 py-2">{col.detected ? "Detectada" : "Valor por defecto / ausente"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.sample_rows.length > 0 ? (
            <div className="mt-4 overflow-x-auto">
              <p className="mb-2 text-sm font-medium">Muestra de filas</p>
              <table className="min-w-full text-left text-xs">
                <thead className="bg-slate-50 uppercase text-slate-500">
                  <tr>
                    {preview.detected_columns.map((col) => (
                      <th key={col} className="px-2 py-2">
                        {col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.sample_rows.map((row, idx) => (
                    <tr key={idx} className="border-t">
                      {preview.detected_columns.map((col) => (
                        <td key={col} className="px-2 py-2">
                          {row[col] ?? ""}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {preview.warnings.length > 0 || preview.errors.length > 0 ? (
            <ul className="mt-3 space-y-1 text-sm text-amber-800">
              {[...preview.errors, ...preview.warnings].slice(0, 12).map((issue, idx) => (
                <li key={`${issue.row_number}-${idx}`}>
                  Fila {issue.row_number}: {issue.message}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm text-emerald-800">Sin advertencias de validación en la muestra.</p>
          )}
          <p className="mt-2 text-xs text-slate-500">
            Altas nuevas: {preview.diff_summary.new_skus} · Actualizaciones: {preview.diff_summary.updated_skus}
          </p>
        </section>
      ) : null}

      {preview ? (
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs uppercase tracking-wide text-slate-500">Paso 3</p>
          <h3 className="font-semibold">Importar al catálogo del tenant</h3>
          <p className="mt-1 text-sm text-slate-600">
            Se usa la ruta canónica de un salto. `price_updated_at` se conserva y nunca se sustituye por
            `synced_at`.
          </p>
          <button
            className="mt-3 rounded bg-ink-950 px-3 py-2 text-sm text-white disabled:opacity-40"
            disabled={busy}
            onClick={() => void commitImport()}
          >
            Importar al catálogo
          </button>
        </section>
      ) : null}

      {busy ? <p className="text-sm text-slate-500">Procesando…</p> : null}
      {summary ? (
        <p className="rounded border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
          {summary.message} Los SKUs importados ya se pueden buscar y cotizar en RFQs nuevas.
        </p>
      ) : null}
      {error ? <p className="text-sm text-rose-700">{error}</p> : null}
    </main>
  );
}
