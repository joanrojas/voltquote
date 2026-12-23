import { commitCatalogUpload } from "@/lib/catalog-import";
import { readCatalogUpload } from "@/lib/catalog-upload";
import { json, requireIdempotencyKey, withTenant } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return withTenant(request, async (tenant) => {
    const idempotency = requireIdempotencyKey(request);
    const { file, mapping } = await readCatalogUpload(request);
    const summary = await commitCatalogUpload(tenant, file, idempotency, mapping);
    return json(summary);
  });
}
