import { previewCatalogUpload } from "@/lib/catalog-import";
import { readCatalogUpload } from "@/lib/catalog-upload";
import { json, withTenant } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return withTenant(request, async (tenant) => {
    const { file, mapping } = await readCatalogUpload(request);
    const preview = await previewCatalogUpload(tenant, file, mapping);
    return json(preview);
  });
}
