import { z } from "zod";
import { exportWonOrder, parseErpOrderFormat } from "@/lib/erp-order-export";
import { requireIdempotencyKey, withTenant } from "@/lib/http";
import { ApiError } from "@/lib/errors";

export const runtime = "nodejs";

const exportBody = z.object({ format: z.string().trim().min(1) }).strict();

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withTenant(request, async (tenant) => {
    const { id } = await context.params;
    const idempotency = requireIdempotencyKey(request);
    const body = exportBody.safeParse(await request.json().catch(() => null));
    if (!body.success) {
      throw new ApiError(400, "VALIDATION_ERROR", "Indica el formato ERP en un objeto JSON válido.");
    }
    const format = parseErpOrderFormat(body.data.format);
    const artifact = await exportWonOrder(tenant, id, format, idempotency);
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
