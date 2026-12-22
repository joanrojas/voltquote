"use client";

import { useEffect, useState } from "react";
import { AlertBanner } from "@/components/ui/feedback";
import type { SourcePreview, SourcePreviewLine, WorkspaceQuoteLine } from "@/lib/types";

const LOAD_ERROR = "No se pudo cargar el archivo original. Recarga la página o pide la lista de nuevo.";

function isActive(line: SourcePreviewLine, active: WorkspaceQuoteLine | null): boolean {
  return Boolean(active && line.line_numbers.includes(active.line_number));
}

/** The API denies framing, so the PDF is shown from an object URL. */
function PdfOriginal({ url, name }: { url: string; name: string }) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current: string | null = null;
    let cancelled = false;
    setFailed(false);
    fetch(url)
      .then(async (response) => {
        if (!response.ok) throw new Error("source");
        const blob = await response.blob();
        if (cancelled) return;
        current = URL.createObjectURL(blob);
        setObjectUrl(current);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      if (current) URL.revokeObjectURL(current);
    };
  }, [url]);
  if (failed) return <AlertBanner>{LOAD_ERROR}</AlertBanner>;
  if (!objectUrl) return <p className="p-3 text-sm text-slate-500">Cargando PDF original…</p>;
  return <iframe title={`PDF original ${name}`} src={objectUrl} className="h-[46vh] w-full rounded border" />;
}

function PhotoOriginal({
  url,
  name,
  lines,
  active,
  onSelectLine,
}: {
  url: string;
  name: string;
  lines: SourcePreviewLine[];
  active: WorkspaceQuoteLine | null;
  onSelectLine: (lineNumber: number) => void;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) return <AlertBanner>{LOAD_ERROR}</AlertBanner>;
  return (
    <div className="relative">
      {/* Private tenant file: next/image would cache an optimized copy. */}
      <img src={url} alt={`Lista original ${name}`} className="block w-full" onError={() => setFailed(true)} />
      {lines.map((line, idx) => {
        const lineNumber = line.line_numbers[0];
        if (!line.region || lineNumber === undefined) return null;
        const [left, top, right, bottom] = line.region;
        const tone = isActive(line, active)
          ? "border-orange-600 bg-orange-400/30"
          : line.doubtful
            ? "border-amber-500 bg-amber-300/20"
            : "border-transparent hover:border-slate-500";
        return (
          <button
            key={idx}
            type="button"
            aria-label={`Ir a la línea ${lineNumber}: ${line.text}`}
            className={`absolute rounded border-2 ${tone}`}
            style={{
              left: `${left * 100}%`,
              top: `${top * 100}%`,
              width: `${(right - left) * 100}%`,
              height: `${(bottom - top) * 100}%`,
            }}
            onClick={() => onSelectLine(lineNumber)}
          />
        );
      })}
    </div>
  );
}

export function DocumentSourcePane({
  rfqId,
  preview,
  active,
  onSelectLine,
}: {
  rfqId: string;
  preview: SourcePreview;
  active: WorkspaceQuoteLine | null;
  onSelectLine: (lineNumber: number) => void;
}) {
  const url = `/api/rfqs/${rfqId}/source`;
  const name = preview.file_name ?? "archivo";
  const lines = preview.lines ?? [];
  return (
    <div className="grid gap-3 p-3 lg:grid-cols-2" data-testid="document-source">
      <div className="max-h-[48vh] overflow-auto">
        {preview.mime === "application/pdf" ? (
          <PdfOriginal url={url} name={name} />
        ) : (
          <PhotoOriginal url={url} name={name} lines={lines} active={active} onSelectLine={onSelectLine} />
        )}
      </div>
      <div className="max-h-[48vh] overflow-auto">
        <p className="text-xs text-slate-600">
          Compara cada renglón con el original. Las marcas sobre la foto son aproximadas.
        </p>
        <ol className="mt-2 space-y-1 text-sm">
          {lines.map((line, idx) => {
            const lineNumber = line.line_numbers[0];
            if (lineNumber === undefined) {
              return (
                <li key={idx} className="px-2 py-1 text-slate-500">
                  {line.text} <span className="text-[11px]">· sin partida</span>
                </li>
              );
            }
            return (
              <li key={idx}>
                <button
                  type="button"
                  aria-current={isActive(line, active) ? "true" : undefined}
                  className={`w-full rounded px-2 py-1 text-left ${
                    isActive(line, active) ? "bg-amber-100" : "hover:bg-slate-50"
                  }`}
                  onClick={() => onSelectLine(lineNumber)}
                >
                  <span className="vq-tabular text-slate-500">{line.line_numbers.join(", ")}</span> {line.text}
                  {line.doubtful ? <span className="ml-1 text-[11px] text-amber-800">· lectura dudosa</span> : null}
                </button>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
