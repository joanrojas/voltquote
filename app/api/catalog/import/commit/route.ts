import { commitCatalogUpload } from "@/lib/catalog-import";
import { readCatalogUpload } from "@/lib/catalog-upload";
import { json, requireIdempotencyKey } from "@/lib/http";
import { withViewerTenant } from "@/lib/viewer-http";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return withViewerTenant(request, async (tenant, identity) => {
    requireIdempotencyKey(request);
    const file = await readCatalogUpload(request);
    const summary = await commitCatalogUpload(tenant, file, identity);
    return json(summary);
  });
}
