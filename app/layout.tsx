import type { Metadata } from "next";
import localFont from "next/font/local";
import Link from "next/link";
import { ActorIdentity } from "@/components/actor-identity";
import { Providers } from "./providers";
import "./globals.css";

const ibmPlexSans = localFont({
  src: [
    { path: "../public/fonts/ibm-plex/IBMPlexSans-Regular.woff2", weight: "400", style: "normal" },
    { path: "../public/fonts/ibm-plex/IBMPlexSans-Medium.woff2", weight: "500", style: "normal" },
    { path: "../public/fonts/ibm-plex/IBMPlexSans-SemiBold.woff2", weight: "600", style: "normal" },
    { path: "../public/fonts/ibm-plex/IBMPlexSans-Bold.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-ibm-plex-sans",
  display: "swap",
});

const ibmPlexMono = localFont({
  src: [
    { path: "../public/fonts/ibm-plex/IBMPlexMono-Regular.woff2", weight: "400", style: "normal" },
    { path: "../public/fonts/ibm-plex/IBMPlexMono-Medium.woff2", weight: "500", style: "normal" },
  ],
  variable: "--font-ibm-plex-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "VoltQuote MX — Mesa de cotizaciones",
  description: "Revisión Traffic-Light y cotización determinística para distribuidores eléctricos.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es-MX" className={`${ibmPlexSans.variable} ${ibmPlexMono.variable}`}>
      <body className={`${ibmPlexSans.className} font-sans`}>
        <Providers>
          <div className="min-h-screen">
            <header className="vq-nav border-b border-ink-800 bg-ink-950 text-white">
              <div className="mx-auto flex h-nav max-w-[1600px] items-center justify-between gap-3 px-4">
                <div className="min-w-0 shrink">
                  <p className="text-[10px] uppercase tracking-[0.22em] text-orange-300">VoltQuote MX</p>
                  <h1 className="truncate text-sm font-semibold leading-tight sm:text-base">
                    Distribuidora Eléctrica del Norte — Demo
                  </h1>
                </div>
                <nav className="flex min-w-0 items-center gap-3 overflow-x-auto text-sm" aria-label="Principal">
                  <Link href="/" className="shrink-0 text-slate-200 underline-offset-2 hover:underline">
                    Bandeja
                  </Link>
                  <Link href="/clientes" className="shrink-0 text-slate-200 underline-offset-2 hover:underline">
                    Compradores
                  </Link>
                  <Link href="/perdidas" className="shrink-0 text-slate-200 underline-offset-2 hover:underline">
                    Pérdidas
                  </Link>
                  <Link href="/tablero" className="shrink-0 text-slate-200 underline-offset-2 hover:underline">
                    Tablero
                  </Link>
                  <Link href="/catalog/import" className="shrink-0 rounded bg-orange-500/20 px-3 py-1 text-orange-100">
                    Cargar catálogo
                  </Link>
                  <span className="hidden rounded-full bg-orange-500/20 px-3 py-1 text-orange-200 sm:inline">
                    Modo Sandbox
                  </span>
                  <ActorIdentity />
                </nav>
              </div>
            </header>
            {children}
          </div>
        </Providers>
      </body>
    </html>
  );
}
