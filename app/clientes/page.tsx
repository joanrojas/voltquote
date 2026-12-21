import Link from "next/link";
import { headers } from "next/headers";
import { CustomersDirectory } from "@/components/customers/customers-directory";
import { ApiError } from "@/lib/errors";
import { resolveViewerActor } from "@/lib/viewer-identity";

export const dynamic = "force-dynamic";

export default async function CustomersPage() {
  try {
    await resolveViewerActor(await headers());
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return (
        <main className="mx-auto max-w-3xl px-4 py-10" data-testid="clientes-signed-out">
          <h2 className="text-2xl font-semibold">Compradores</h2>
          <p className="mt-3 rounded border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
            Inicia sesión para ver y registrar compradores de tu distribuidora. Esta página no expone datos
            de otro tenant.
          </p>
          <Link href="/entrar" className="mt-4 inline-block text-sm text-copper-600 underline">
            Entrar a la demo
          </Link>
        </main>
      );
    }
    throw error;
  }

  return <CustomersDirectory />;
}
