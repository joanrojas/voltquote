import type { Metadata } from "next";
import Link from "next/link";
import { ActorIdentity } from "@/components/actor-identity";
import { Providers } from "./providers";
import "./globals.css";

export const metadata: Metadata = {
  title: "VoltQuote MX — Mesa de cotizaciones",
  description: "Revisión Traffic-Light y cotización determinística para distribuidores eléctricos.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es-MX">
      <body>
        <Providers>
          <div className="min-h-screen">
            <header className="border-b border-slate-200 bg-ink-950 text-white">
              <div className="mx-auto flex max-w-[1600px] items-center justify-between px-4 py-3">
                <div>
                  <p className="text-xs uppercase tracking-[0.2em] text-orange-300">VoltQuote MX</p>
                  <h1 className="text-lg font-semibold">Distribuidora Eléctrica del Norte — Demo</h1>
                </div>
                <div className="flex items-center gap-3 text-sm">
                  <Link href="/" className="text-slate-200 underline-offset-2 hover:underline">
                    Bandeja
                  </Link>
                  <Link href="/clientes" className="text-slate-200 underline-offset-2 hover:underline">
                    Compradores
                  </Link>
                  <Link href="/perdidas" className="text-slate-200 underline-offset-2 hover:underline">
                    Pérdidas
                  </Link>
                  <Link href="/catalog/import" className="rounded bg-orange-500/20 px-3 py-1 text-orange-100">
                    Cargar catálogo
                  </Link>
                  <span className="rounded-full bg-orange-500/20 px-3 py-1 text-orange-200">Modo Sandbox</span>
                  <ActorIdentity />
                </div>
              </div>
            </header>
            {children}
          </div>
        </Providers>
      </body>
    </html>
  );
}
