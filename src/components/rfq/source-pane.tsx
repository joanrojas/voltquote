"use client";

import { DocumentSourcePane } from "@/components/rfq/document-source-pane";
import type { RfqWorkspaceResponse, WorkspaceQuoteLine } from "@/lib/types";

export function SourcePane({
  rfqId,
  preview,
  active,
  onSelectLine,
  originalMedia,
}: {
  rfqId: string;
  preview: RfqWorkspaceResponse["source_preview"];
  active: WorkspaceQuoteLine | null;
  onSelectLine: (lineNumber: number) => void;
  originalMedia?: { name: string; mime: string } | null;
}) {
  if (preview.kind === "DOCUMENT") {
    return <DocumentSourcePane rfqId={rfqId} preview={preview} active={active} onSelectLine={onSelectLine} />;
  }
  if (originalMedia) {
    return (
      <div className="grid gap-3">
        <DocumentSourcePane
          rfqId={rfqId}
          preview={{
            ...preview,
            kind: "DOCUMENT",
            mime: originalMedia.mime,
            file_name: originalMedia.name,
          }}
          active={active}
          onSelectLine={onSelectLine}
        />
        <SourcePane rfqId={rfqId} preview={preview} active={active} onSelectLine={onSelectLine} />
      </div>
    );
  }
  if (preview.kind === "MULTI") {
    return (
      <>
        {(preview.parts ?? []).map((part, idx) => (
          <section key={idx} className="border-b border-slate-100">
            <h3 className="px-2 py-1.5 text-xs font-semibold text-slate-700">{part.file_name ?? "Texto pegado"}</h3>
            <SourcePane rfqId={rfqId} preview={part} active={active} onSelectLine={onSelectLine} />
          </section>
        ))}
      </>
    );
  }
  if (preview.kind === "EXCEL" || preview.kind === "CSV") {
    return (
      <table className="min-w-full text-xs">
        <thead>
          <tr className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
            {(preview.headers ?? []).map((header) => (
              <th key={header} className="px-2 py-1.5 text-left font-medium">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(preview.rows ?? []).map((row, idx) => {
            const lineNumber = row.line_number ?? idx + 1;
            const highlighted = active?.line_number === lineNumber;
            return (
              <tr
                key={idx}
                className={highlighted ? "bg-amber-100" : "hover:bg-slate-50"}
                onClick={() => onSelectLine(lineNumber)}
              >
                {row.cells.map((cell, i) => (
                  <td key={i} className="px-2 py-1">
                    {cell}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    );
  }

  const text = preview.text ?? "";
  const lines = text.split(/\n/);
  return (
    <pre className="whitespace-pre-wrap p-3 font-sans text-sm leading-relaxed">
      {lines.map((line, idx) => {
        const highlighted = Boolean(active?.raw_text && line.includes(active.raw_text));
        return (
          <div key={idx} className={highlighted ? "bg-amber-100" : ""}>
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}
