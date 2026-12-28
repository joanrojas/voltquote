import Link from "next/link";
import { headers } from "next/headers";
import { TeamDirectory } from "./team-directory";
import { ApiError } from "@/lib/errors";
import { requireTeamOwnerRole } from "@/lib/roles";
import { resolveTenant } from "@/lib/tenant";
import { resolveViewerActor } from "@/lib/viewer-identity";

export const dynamic = "force-dynamic";

export default async function EquipoPage() {
  try {
    const actor = await resolveViewerActor(await headers());
    const tenant = await resolveTenant(actor);
    requireTeamOwnerRole(tenant);
    return <TeamDirectory />;
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      return (
        <main className="mx-auto max-w-3xl px-4 py-10" data-testid="equipo-forbidden">
          <h2 className="text-2xl font-semibold">Equipo</h2>
          <p className="mt-3 rounded border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950" role="alert">
            {error.message}
          </p>
          <Link href="/" className="mt-4 inline-block text-sm text-copper-600 underline">
            Volver a la bandeja
          </Link>
        </main>
      );
    }
    if (error instanceof ApiError && error.status === 401) {
      return (
        <main className="mx-auto max-w-3xl px-4 py-10" data-testid="equipo-signed-out">
          <h2 className="text-2xl font-semibold">Equipo</h2>
          <p className="mt-3 rounded border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
            Inicia sesión para administrar al equipo de tu distribuidora. Solo verás datos de tu empresa.
          </p>
          <Link href="/entrar" className="mt-4 inline-block text-sm text-copper-600 underline">
            Entrar
          </Link>
        </main>
      );
    }
    return (
      <main className="mx-auto max-w-3xl px-4 py-10" data-testid="equipo-error">
        <h2 className="text-2xl font-semibold">Equipo</h2>
        <p className="mt-3 rounded border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800" role="alert">
          {error instanceof ApiError ? error.message : "No se pudo cargar el equipo. Recarga la página."}
        </p>
      </main>
    );
  }
}
