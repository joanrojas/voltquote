import { z } from "zod";
import { ApiError } from "@/lib/errors";
import { withTenant } from "@/lib/http";
import { getRfqSourceFile } from "@/lib/quote-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ParamsSchema = z.object({ id: z.string().uuid() });

/** Original photo or PDF of an RFQ, for the review pane. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return withTenant(request, async (tenant) => {
    const params = ParamsSchema.safeParse(await context.params);
    if (!params.success) throw new ApiError(400, "VALIDATION_ERROR", "El identificador de la solicitud no es válido");
    const file = await getRfqSourceFile(tenant, params.data.id);
    return new Response(new Uint8Array(file.content), {
      status: 200,
      headers: {
        // Only the MIME types that intake verified by content are ever stored.
        "content-type": file.mime,
        "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(file.file_name)}`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  });
}
