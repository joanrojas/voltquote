"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

const OWNER_LINKS = [
  { href: "/tablero", label: "Resultados" },
  { href: "/equipo", label: "Equipo" },
  { href: "/catalog/import", label: "Cargar catálogo" },
] as const;

/** Pages the owner opens now and then. Sellers keep only Bandeja and Compradores in the menu. */
export function OwnerMenu() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={root} className="relative shrink-0">
      <button
        ref={button}
        type="button"
        className="text-slate-200 underline-offset-2 hover:underline"
        aria-expanded={open}
        aria-controls="owner-menu"
        onClick={() => setOpen((current) => !current)}
      >
        Dueño <span aria-hidden="true">▾</span>
      </button>
      <ul
        id="owner-menu"
        hidden={!open}
        className="absolute right-0 top-full z-40 mt-2 w-48 rounded-lg border border-slate-200 bg-white py-1 text-ink-950 shadow-panel"
      >
        {OWNER_LINKS.map(({ href, label }) => (
          <li key={href}>
            <Link href={href} className="block px-4 py-2 hover:bg-slate-50" onClick={() => setOpen(false)}>
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
