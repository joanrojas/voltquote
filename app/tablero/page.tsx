import Link from "next/link";
import { headers } from "next/headers";
import { OwnerDashboardView } from "@/components/analytics/owner-dashboard";
import { loadOwnerDashboard } from "@/lib/analytics";
import { parseAnalyticsQuery } from "@/lib/analytics-schemas";
import { ApiError } from "@/lib/errors";
import { withDistributorStore } from "@/lib/store";
import { assertOwnerDashboardAccess } from "@/lib/roles";
import { resolveTenant } from "@/lib/tenant";
import { resolveViewerActor } from "@/lib/viewer-identity";

export const dynamic = "force-dynamic";

type PageParams = Record<string, string | string[] | undefined>;

function toSearchParams(params: PageParams): URLSearchParams {
  const result = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first) result.set(key, first);
  }
  return result;
}

export default async function TableroPage({ searchParams }: { searchParams: Promise<PageParams> }) {
  try {
    const actor = await resolveViewerActor(await headers());
    const query = parseAnalyticsQuery(toSearchParams(await searchParams));
    const tenant = await resolveTenant(actor);
    assertOwnerDashboardAccess(tenant);
    const dashboard = await withDistributorStore(tenant.distributor_id, () => loadOwnerDashboard(tenant, query));
    return <OwnerDashboardView {...dashboard} />;
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      return (
        <main className="mx-auto max-w-3xl px-4 py-10" data-testid="tablero-forbidden">
          <h2 className="text-2xl font-semibold">Tablero del dueño</h2>
          <p className="mt-3 rounded border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950" role="alert">
            {error.message}
          </p>
        </main>
      );
    }
    if (error instanceof ApiError && error.status === 401) {
      return (
        <main className="mx-auto max-w-3xl px-4 py-10" data-testid="tablero-signed-out">
          <h2 className="text-2xl font-semibold">Tablero del dueño</h2>
          <p className="mt-3 rounded border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
            Inicia sesión para ver los indicadores de tu distribuidora. Solo verás datos de tu empresa.
          </p>
          <Link href="/entrar" className="mt-4 inline-block text-sm text-copper-600 underline">
            Entrar a la demo
          </Link>
        </main>
      );
    }
    return (
      <main className="mx-auto max-w-3xl px-4 py-10" data-testid="tablero-error">
        <h2 className="text-2xl font-semibold">Tablero del dueño</h2>
        <p className="mt-3 rounded border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800" role="alert">
          {error instanceof ApiError ? error.message : "No se pudo cargar el tablero. Recarga la página."}
        </p>
        <Link href="/tablero" className="mt-4 inline-block text-sm text-copper-600 underline">
          Ver el tablero sin filtros
        </Link>
      </main>
    );
  }
}
