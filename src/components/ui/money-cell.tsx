import { formatMxn } from "@/lib/money";

/** Display-only money cell. Formats server-computed amounts; never recomputes tax, FX, or totals. */
export function MoneyCell({
  amount,
  currency = "MXN",
  emptyLabel = "—",
  className = "",
}: {
  amount: number | null | undefined;
  currency?: "MXN" | "USD";
  emptyLabel?: string;
  className?: string;
}) {
  if (amount === null || amount === undefined || Number.isNaN(amount)) {
    return <span className={`money-cell text-slate-400 ${className}`}>{emptyLabel}</span>;
  }
  return (
    <span className={`money-cell font-medium text-ink-950 ${className}`} data-currency={currency}>
      {formatMxn(amount, currency)}
    </span>
  );
}
