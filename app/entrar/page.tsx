"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";
import { api } from "@/lib/api-client";
import { ActionButton } from "@/components/ui/action-button";
import { AlertBanner } from "@/components/ui/feedback";

export default function EntrarPage() {
  const [accessCode, setAccessCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api<{ ok: true }>("/api/auth/demo", {
        method: "POST",
        body: JSON.stringify({ access_code: accessCode }),
      });
      window.location.href = "/";
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "";
      setError(message || "No se pudo entrar a la demo. Inténtalo de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-[70vh] max-w-md items-center px-4 py-10" data-testid="entrar-page">
      <section className="w-full rounded-xl border border-slate-200 bg-white p-6 shadow-panel">
        <p className="text-xs uppercase tracking-[0.2em] text-copper-600">VoltQuote MX</p>
        <h2 className="mt-2 text-2xl font-semibold">Entrar a la demo</h2>
        <p className="mt-2 text-sm text-slate-600">
          Ingresa el código de acceso de la distribuidora demo para abrir la bandeja de cotizaciones.
        </p>
        <form className="mt-5 space-y-3" onSubmit={onSubmit}>
          <label className="block text-sm font-medium text-slate-700" htmlFor="demo-access-code">
            Código de acceso
          </label>
          <input
            id="demo-access-code"
            name="access_code"
            type="password"
            autoComplete="current-password"
            className="w-full rounded-lg border border-slate-300 p-2 text-sm"
            value={accessCode}
            onChange={(event) => setAccessCode(event.target.value)}
            disabled={busy}
          />
          <ActionButton type="submit" className="w-full" busy={busy} busyLabel="Entrando…" disabled={!accessCode.trim()}>
            Entrar
          </ActionButton>
        </form>
        {error ? (
          <div className="mt-3">
            <AlertBanner>{error}</AlertBanner>
          </div>
        ) : null}
        <Link href="/" className="mt-4 inline-block text-sm text-copper-700 underline">
          Volver a la bandeja
        </Link>
      </section>
    </main>
  );
}
