import { patchQuoteLine } from "@/lib/quote-service";
import { json, withTenant } from "@/lib/http";
import { ApiError } from "@/lib/errors";
import type { PatchQuoteLineRequest } from "@/lib/types";

export const runtime = "nodejs";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; lineId: string }> },
) {
  return withTenant(request, async (tenant) => {
    const { id, lineId } = await context.params;
    const body = (await request.json()) as PatchQuoteLineRequest;
    if (typeof body.expected_quote_version !== "number") {
      throw new ApiError(400, "VALIDATION_ERROR", "expected_quote_version es obligatorio");
    }
    const result = await patchQuoteLine(tenant, id, lineId, body);
    return json(result);
  });
}
