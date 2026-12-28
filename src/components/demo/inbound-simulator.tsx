"use client";

import Link from "next/link";
import { useState } from "react";
import { ActionButton } from "@/components/ui/action-button";
import { AlertBanner } from "@/components/ui/feedback";
import { api } from "@/lib/api-client";

type Scenario = "email" | "whatsapp_voice" | "whatsapp_photo";

interface SimulatorResponse {
  ok: true;
  scenario: Scenario;
  channel: "EMAIL" | "WHATSAPP";
  rfq_id: string;
  duplicate: boolean;
  line_count: number | null;
}

const ACTIONS: Array<{ scenario: Scenario; label: string; detail: string }> = [
  {
    scenario: "email",
    label: "Simular correo",
    detail: "Envía un webhook firmado de Postmark con una lista en español y un CSV.",
  },
  {
    scenario: "whatsapp_voice",
    label: "Simular nota de voz de WhatsApp",
    detail: "Envía un webhook oficial de Meta con una nota de voz de prueba, sin llamar a Graph API.",
  },
  {
    scenario: "whatsapp_photo",
    label: "Simular foto de WhatsApp",
    detail: "Envía un webhook oficial de Meta con una foto de lista manuscrita de prueba.",
  },
];

export function InboundSimulator() {
  const [busy, setBusy] = useState<Scenario | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SimulatorResponse | null>(null);

  async function run(scenario: Scenario) {
    setBusy(scenario);
    setError(null);
    try {
      const next = await api<SimulatorResponse>("/api/demo/inbound-simulator", {
        method: "POST",
        body: JSON.stringify({ scenario }),
      });
      setResult(next);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message.trim() : "";
      setError(message || "No se pudo simular la solicitud. Inténtalo de nuevo.");
      setResult(null);
    } finally {
      setBusy(null);
    }
  }

  return (
    <main className="mx-auto max-w-3xl space-y-6 px-4 py-8" data-testid="demo-inbound-simulator">
      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-panel">
        <p className="text-xs uppercase tracking-[0.2em] text-copper-600">Modo demo</p>
        <h2 className="mt-2 text-2xl font-semibold">Simulador de solicitudes</h2>
        <p className="mt-2 text-sm text-slate-600">
          Dispara webhooks firmados de correo y WhatsApp hacia la bandeja de Distribuidora Eléctrica del Norte —
          Demo. No usa Postmark, Resend ni Meta en vivo.
        </p>
        <div className="mt-5 grid gap-3">
          {ACTIONS.map((action) => (
            <div key={action.scenario} className="rounded-lg border border-slate-200 p-4">
              <p className="text-sm text-slate-600">{action.detail}</p>
              <ActionButton
                className="mt-3"
                variant={action.scenario === "email" ? "primary" : "secondary"}
                busy={busy === action.scenario}
                busyLabel="Enviando…"
                disabled={busy !== null}
                data-testid={`simulate-${action.scenario}`}
                onClick={() => void run(action.scenario)}
              >
                {action.label}
              </ActionButton>
            </div>
          ))}
        </div>
        {error ? (
          <div className="mt-4" data-testid="simulator-error">
            <AlertBanner>{error}</AlertBanner>
          </div>
        ) : null}
        {result ? (
          <div className="mt-4 space-y-2" data-testid="simulator-success">
            <AlertBanner tone="notice">
              {result.channel === "EMAIL" ? "Llegó una solicitud por correo." : "Llegó una solicitud por WhatsApp."}{" "}
              Revisa las partidas en la bandeja.
            </AlertBanner>
            <p className="text-sm">
              <Link className="text-copper-700 underline" href={`/rfqs/${result.rfq_id}`} data-testid="simulator-rfq-link">
                Abrir la solicitud simulada
              </Link>
              {" · "}
              <Link className="text-copper-700 underline" href="/">
                Ir a la bandeja
              </Link>
            </p>
          </div>
        ) : null}
      </section>
    </main>
  );
}
