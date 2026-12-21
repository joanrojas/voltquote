"use client";

import type { RfqWorkspaceResponse, WorkspaceQuoteLine } from "@/lib/types";

export function SourcePane({
  preview,
  active,
  onSelectLine,
}: {
  preview: RfqWorkspaceResponse["source_preview"];
  active: WorkspaceQuoteLine | null;
  onSelectLine: (lineNumber: number) => void;
}) {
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
            const lineNumber = idx + 1;
            const highlighted = active?.line_number === lineNumber;
            return (
              <tr
                key={row.row}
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
