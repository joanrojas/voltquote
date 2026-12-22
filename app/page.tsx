import Link from "next/link";
import { headers } from "next/headers";
import { QuoteQueue } from "@/components/inbox/quote-queue";
import { isDemoViewer } from "@/lib/demo-mode";
import { ApiError } from "@/lib/errors";
import { resolveViewerActor } from "@/lib/viewer-identity";

export default async function IntakeQueuePage() {
  let demoMode: boolean;
  try {
    demoMode = isDemoViewer(await resolveViewerActor(await headers()));
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return (
        <main
          className="mx-auto flex min-h-[70vh] max-w-xl items-center px-4 py-10"
          data-testid="inbox-signed-out"
        >
          <section className="w-full rounded-xl border border-slate-200 bg-white p-6 shadow-panel">
            <p className="text-xs uppercase tracking-[0.2em] text-copper-600">VoltQuote MX</p>
            <h2 className="mt-2 text-2xl font-semibold">Bandeja de solicitudes</h2>
            <p className="mt-2 text-sm text-slate-600">
              Inicia sesión con el código de la demo para ver las solicitudes por atender, cargar un ejemplo y
              cotizar.
            </p>
            <Link
              href="/entrar"
              className="mt-5 inline-flex rounded-lg bg-ink-950 px-4 py-2 text-sm font-medium text-white"
            >
              Entrar a la demo
            </Link>
          </section>
        </main>
      );
    }
    throw error;
  }

  return <QuoteQueue demoMode={demoMode} />;
}
