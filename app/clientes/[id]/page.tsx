import Link from "next/link";
import { headers } from "next/headers";
import { CustomerDetail } from "@/components/customers/customer-detail";
import { ApiError } from "@/lib/errors";
import { resolveViewerActor } from "@/lib/viewer-identity";

export const dynamic = "force-dynamic";

export default async function CustomerDetailPage() {
  try {
    await resolveViewerActor(await headers());
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return (
        <main className="mx-auto max-w-3xl px-4 py-10" data-testid="cliente-detail-signed-out">
          <h2 className="text-2xl font-semibold">Comprador</h2>
          <p className="mt-3 rounded border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
            Inicia sesión para ver el detalle de este comprador. Esta página no expone datos de otro tenant.
          </p>
          <Link href="/entrar" className="mt-4 inline-block text-sm text-copper-600 underline">
            Entrar a la demo
          </Link>
        </main>
      );
    }
    throw error;
  }

  return <CustomerDetail />;
}
