import Link from "next/link";
import { headers } from "next/headers";
import { InboundSimulator } from "@/components/demo/inbound-simulator";
import { isDemoViewer } from "@/lib/demo-mode";
import { ApiError } from "@/lib/errors";
import { resolveTenant } from "@/lib/tenant";
import { resolveViewerActor } from "@/lib/viewer-identity";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";

export default async function DemoSimulatorPage() {
  try {
    const actor = await resolveViewerActor(await headers());
    if (!isDemoViewer(actor)) {
      return (
        <main className="mx-auto flex min-h-[70vh] max-w-xl items-center px-4 py-10" data-testid="simulator-forbidden">
          <section className="w-full rounded-xl border border-slate-200 bg-white p-6 shadow-panel">
            <h2 className="text-2xl font-semibold">Simulador de solicitudes</h2>
            <p className="mt-2 text-sm text-slate-600">
              El simulador solo está disponible en la demo de Distribuidora Eléctrica del Norte.
            </p>
            <Link href="/" className="mt-5 inline-flex rounded-lg bg-ink-950 px-4 py-2 text-sm font-medium text-white">
              Volver a la bandeja
            </Link>
          </section>
        </main>
      );
    }
    const tenant = await resolveTenant(actor);
    if (tenant.distributor_id !== SANDBOX_DISTRIBUTOR_ID) {
      return (
        <main className="mx-auto flex min-h-[70vh] max-w-xl items-center px-4 py-10" data-testid="simulator-forbidden">
          <section className="w-full rounded-xl border border-slate-200 bg-white p-6 shadow-panel">
            <h2 className="text-2xl font-semibold">Simulador de solicitudes</h2>
            <p className="mt-2 text-sm text-slate-600">
              El simulador solo funciona en Distribuidora Eléctrica del Norte — Demo.
            </p>
            <Link href="/" className="mt-5 inline-flex rounded-lg bg-ink-950 px-4 py-2 text-sm font-medium text-white">
              Volver a la bandeja
            </Link>
          </section>
        </main>
      );
    }
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return (
        <main
          className="mx-auto flex min-h-[70vh] max-w-xl items-center px-4 py-10"
          data-testid="simulator-signed-out"
        >
          <section className="w-full rounded-xl border border-slate-200 bg-white p-6 shadow-panel">
            <p className="text-xs uppercase tracking-[0.2em] text-copper-600">VoltQuote MX</p>
            <h2 className="mt-2 text-2xl font-semibold">Simulador de solicitudes</h2>
            <p className="mt-2 text-sm text-slate-600">
              Inicia sesión con el código de la demo para simular un correo o un WhatsApp y verlo llegar a la
              bandeja.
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

  return <InboundSimulator />;
}
