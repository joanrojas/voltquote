"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";
import { api } from "@/lib/api-client";
import { ActionButton } from "@/components/ui/action-button";
import { AlertBanner } from "@/components/ui/feedback";

export default function EntrarPage() {
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [accessCode, setAccessCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSendCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await api<{ ok: true; message: string }>("/api/auth/otp/start", {
        method: "POST",
        body: JSON.stringify({ email }),
      });
      setCodeSent(true);
      setNotice(result.message);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "";
      setError(message || "No se pudo enviar el código. Inténtalo de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  async function onVerify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api<{ ok: true }>("/api/auth/otp/verify", {
        method: "POST",
        body: JSON.stringify({ email, token }),
      });
      window.location.href = "/";
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "";
      setError(message || "No se pudo entrar. Revisa el código e inténtalo de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  async function onDemoSubmit(event: FormEvent<HTMLFormElement>) {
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
        <h2 className="mt-2 text-2xl font-semibold">Entrar</h2>
        <p className="mt-2 text-sm text-slate-600">
          Ingresa tu correo. Te enviamos un código de un solo uso; no guardamos contraseñas.
        </p>
        {!codeSent ? (
          <form className="mt-5 space-y-3" onSubmit={onSendCode} data-testid="otp-start-form">
            <label className="block text-sm font-medium text-slate-700" htmlFor="personal-email">
              Correo
            </label>
            <input
              id="personal-email"
              name="email"
              type="email"
              autoComplete="email"
              inputMode="email"
              className="w-full rounded-lg border border-slate-300 p-3 text-base"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              disabled={busy}
            />
            <ActionButton type="submit" className="w-full" busy={busy} busyLabel="Enviando…" disabled={!email.trim()}>
              Enviar código
            </ActionButton>
          </form>
        ) : (
          <form className="mt-5 space-y-3" onSubmit={onVerify} data-testid="otp-verify-form">
            <label className="block text-sm font-medium text-slate-700" htmlFor="personal-otp">
              Código de un solo uso
            </label>
            <input
              id="personal-otp"
              name="token"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              className="w-full rounded-lg border border-slate-300 p-3 text-base tracking-[0.3em]"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              disabled={busy}
            />
            <ActionButton type="submit" className="w-full" busy={busy} busyLabel="Entrando…" disabled={!token.trim()}>
              Entrar
            </ActionButton>
            <button
              type="button"
              className="text-sm text-copper-700 underline"
              onClick={() => {
                setCodeSent(false);
                setToken("");
                setNotice(null);
              }}
            >
              Usar otro correo
            </button>
          </form>
        )}
        {notice ? (
          <div className="mt-3">
            <AlertBanner tone="notice">{notice}</AlertBanner>
          </div>
        ) : null}

        <div className="mt-8 border-t border-slate-200 pt-5">
          <h3 className="text-lg font-semibold">Entrar a la demo</h3>
          <p className="mt-2 text-sm text-slate-600">
            El código compartido abre solo la distribuidora demo. No sirve para un equipo real.
          </p>
          <form className="mt-4 space-y-3" onSubmit={onDemoSubmit}>
            <label className="block text-sm font-medium text-slate-700" htmlFor="demo-access-code">
              Código de acceso
            </label>
            <input
              id="demo-access-code"
              name="access_code"
              type="password"
              autoComplete="current-password"
              className="w-full rounded-lg border border-slate-300 p-3 text-base"
              value={accessCode}
              onChange={(event) => setAccessCode(event.target.value)}
              disabled={busy}
            />
            <ActionButton
              type="submit"
              variant="secondary"
              className="w-full"
              busy={busy}
              busyLabel="Entrando…"
              disabled={!accessCode.trim()}
            >
              Entrar a la demo
            </ActionButton>
          </form>
        </div>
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
