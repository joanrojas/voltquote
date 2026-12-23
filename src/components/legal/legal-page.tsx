import Link from "next/link";
import type { ReactNode } from "react";

export function LegalPage({
  title,
  testId,
  children,
}: {
  title: string;
  testId: string;
  children: ReactNode;
}) {
  return (
    <main className="mx-auto max-w-3xl px-4 py-10" data-testid={testId}>
      <p className="text-xs uppercase tracking-[0.2em] text-copper-600">VoltQuote MX</p>
      <h2 className="mt-2 text-2xl font-semibold">{title}</h2>
      <div className="mt-6 space-y-4 text-sm leading-relaxed text-slate-700">{children}</div>
      <nav className="mt-8 flex flex-wrap gap-4 text-sm" aria-label="Páginas públicas">
        <Link href="/privacy" className="text-copper-700 underline">
          Aviso de privacidad
        </Link>
        <Link href="/data-deletion" className="text-copper-700 underline">
          Eliminación de datos
        </Link>
        <Link href="/" className="text-copper-700 underline">
          Bandeja
        </Link>
      </nav>
    </main>
  );
}
