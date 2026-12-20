import { CATALOG_TEMPLATE_FILENAME, catalogTemplateBytes } from "@/lib/catalog-import";
import { withViewerTenant } from "@/lib/viewer-http";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return withViewerTenant(request, async () => {
    const bytes = catalogTemplateBytes();
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${CATALOG_TEMPLATE_FILENAME}"`,
      },
    });
  });
}
