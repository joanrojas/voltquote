import { confirmPendingCatalogRefresh } from "@/lib/catalog-refresh";
import { json, requireIdempotencyKey, withTenant } from "@/lib/http";
import { ApiError } from "@/lib/errors";
import { z } from "zod";

export const runtime = "nodejs";

const BodySchema = z.object({ confirm_unusual: z.boolean().optional() }).strict();

export async function POST(request: Request) {
  return withTenant(request, async (tenant) => {
    const idempotency = requireIdempotencyKey(request);
    const parsed = BodySchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) {
      throw new ApiError(400, "VALIDATION_ERROR", "La confirmación no es válida.");
    }
    return json(await confirmPendingCatalogRefresh(tenant, idempotency, parsed.data.confirm_unusual === true));
  });
}
