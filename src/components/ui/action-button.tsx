import type { ButtonHTMLAttributes, ReactNode } from "react";

/** `primary` is reserved for the one next step of a screen or dialog. Pressed tabs and filters use `selected`. */
type Variant = "primary" | "secondary" | "selected" | "ghost" | "danger";

const VARIANT_CLASS: Record<Variant, string> = {
  primary: "bg-ink-950 text-white hover:bg-ink-800",
  secondary: "border border-slate-300 bg-white text-ink-950 hover:bg-slate-50",
  selected: "border border-ink-950 bg-slate-200 text-ink-950",
  ghost: "bg-transparent text-copper-700 underline-offset-2 hover:underline",
  danger: "bg-rose-700 text-white hover:bg-rose-800",
};

const BASE_CLASS =
  "inline-flex items-center justify-center rounded-lg px-3 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50";

/** For links that look like a button. */
export function actionClass(variant: Variant, className = ""): string {
  return `${BASE_CLASS} ${VARIANT_CLASS[variant]} ${className}`;
}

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
      data-variant={variant}
      className={actionClass(variant, className)}
      {...props}
    >
      {busy ? busyLabel ?? children : children}
    </button>
  );
}
