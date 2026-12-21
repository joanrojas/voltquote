import type { ReactNode } from "react";

export type StatusBadgeTone =
  | "neutral"
  | "draft"
  | "approved"
  | "sent"
  | "won"
  | "lost"
  | "red"
  | "yellow"
  | "green"
  | "sla-ok"
  | "sla-warn"
  | "sla-breach";

const TONE_CLASS: Record<StatusBadgeTone, string> = {
  neutral: "bg-slate-100 text-slate-800 ring-slate-200",
  draft: "bg-slate-100 text-slate-800 ring-slate-200",
  approved: "bg-sky-100 text-sky-950 ring-sky-200",
  sent: "bg-indigo-100 text-indigo-950 ring-indigo-200",
  won: "bg-emerald-100 text-emerald-950 ring-emerald-200",
  lost: "bg-rose-100 text-rose-950 ring-rose-200",
  red: "traffic-red ring-rose-200",
  yellow: "traffic-yellow ring-amber-200",
  green: "traffic-green ring-emerald-200",
  "sla-ok": "bg-emerald-50 text-emerald-900 ring-emerald-200",
  "sla-warn": "bg-amber-50 text-amber-950 ring-amber-200",
  "sla-breach": "bg-rose-50 text-rose-950 ring-rose-200",
};

export function StatusBadge({
  tone = "neutral",
  children,
  className = "",
  title,
}: {
  tone?: StatusBadgeTone;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={`inline-flex items-center whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide ring-1 ring-inset ${TONE_CLASS[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function quoteStatusTone(status: string): StatusBadgeTone {
  switch (status) {
    case "DRAFT":
      return "draft";
    case "APPROVED":
      return "approved";
    case "SENT":
      return "sent";
    case "WON":
      return "won";
    case "LOST":
      return "lost";
    default:
      return "neutral";
  }
}
