import { z } from "zod";
import { ApiError } from "@/lib/errors";
import { json, requireIdempotencyKey, withTenant } from "@/lib/http";
import { reviseQuote } from "@/lib/quote-revisions";

export const runtime = "nodejs";
export const maxDuration = 60;

const ReviseQuoteSchema = z.object({ expected_quote_version: z.number().int().positive() }).strict();

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withTenant(request, async (tenant) => {
    const { id } = await context.params;
    const idempotency = requireIdempotencyKey(request);
    const parsed = ReviseQuoteSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new ApiError(400, "VALIDATION_ERROR", "Falta la versión de la cotización. Recarga la página e inténtalo de nuevo.");
    }
    return json(await reviseQuote(tenant, id, parsed.data, idempotency), 201);
  });
}
