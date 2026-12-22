import Link from "next/link";

const TABS = [
  { id: "tablero", href: "/tablero", label: "Indicadores" },
  { id: "perdidas", href: "/perdidas", label: "Pérdidas" },
] as const;

export function ResultsTabs({ active }: { active: (typeof TABS)[number]["id"] }) {
  return (
    <nav className="mx-auto flex max-w-6xl gap-4 px-4 pt-4 text-sm" aria-label="Resultados">
      {TABS.map((tab) => (
        <Link
          key={tab.id}
          href={tab.href}
          aria-current={tab.id === active ? "page" : undefined}
          className={`border-b-2 pb-1 ${
            tab.id === active
              ? "border-copper-600 font-semibold text-ink-950"
              : "border-transparent text-slate-600 hover:underline"
          }`}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
