import type { ReactNode } from "react";

export function AlertBanner({
  children,
  tone = "error",
}: {
  children: ReactNode;
  tone?: "error" | "notice" | "info";
}) {
  const toneClass =
    tone === "error"
      ? "border-rose-200 bg-rose-50 text-rose-800"
      : tone === "notice"
        ? "border-emerald-200 bg-emerald-50 text-emerald-900"
        : "border-slate-200 bg-slate-50 text-slate-700";
  return (
    <p className={`rounded-lg border p-3 text-sm ${toneClass}`} role={tone === "error" ? "alert" : "status"}>
      {children}
    </p>
  );
}

export function EmptyState({ title, detail }: { title: string; detail?: string }) {
  return (
    <div className="px-4 py-8 text-center">
      <p className="text-sm font-medium text-slate-700">{title}</p>
      {detail ? <p className="mt-1 text-sm text-slate-500">{detail}</p> : null}
    </div>
  );
}

export function InlineNotice({ children }: { children: ReactNode }) {
  return <p className="text-sm text-slate-700">{children}</p>;
}
