import { exportWonOrder, parseErpOrderFormat } from "@/lib/erp-order-export";
import { requireIdempotencyKey } from "@/lib/http";
import { ApiError } from "@/lib/errors";
import { withViewerTenant } from "@/lib/viewer-http";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withViewerTenant(request, async (tenant, identity) => {
    const { id } = await context.params;
    const idempotency = requireIdempotencyKey(request);
    const body = (await request.json().catch(() => null)) as { format?: string } | null;
    if (!body || typeof body !== "object") {
      throw new ApiError(400, "VALIDATION_ERROR", "JSON inválido");
    }
    const format = parseErpOrderFormat(body.format);
    const artifact = await exportWonOrder(tenant, id, format, identity, idempotency);
    return new Response(new Uint8Array(artifact.bytes), {
      status: 200,
      headers: {
        "content-type": artifact.content_type,
        "content-disposition": `attachment; filename="${artifact.filename}"`,
        "x-voltquote-export-confirmation": encodeURIComponent(artifact.confirmation),
        "x-voltquote-export-sha256": artifact.sha256,
      },
    });
  });
}
