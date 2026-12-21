import type { ButtonHTMLAttributes, ReactNode } from "react";

type Variant = "primary" | "secondary" | "ghost" | "copper" | "danger";

const VARIANT_CLASS: Record<Variant, string> = {
  primary: "bg-ink-950 text-white hover:bg-ink-800",
  secondary: "border border-slate-300 bg-white text-ink-950 hover:bg-slate-50",
  ghost: "bg-transparent text-copper-700 underline-offset-2 hover:underline",
  copper: "bg-copper-500 text-white hover:bg-copper-600",
  danger: "bg-rose-700 text-white hover:bg-rose-800",
};

export function ActionButton({
  variant = "primary",
  busy = false,
  busyLabel,
  children,
  className = "",
  disabled,
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  busy?: boolean;
  busyLabel?: string;
  children: ReactNode;
}) {
  return (
    <button
      type={type}
      disabled={disabled || busy}
      className={`inline-flex items-center justify-center rounded-lg px-3 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${VARIANT_CLASS[variant]} ${className}`}
      {...props}
    >
      {busy ? busyLabel ?? children : children}
    </button>
  );
}
