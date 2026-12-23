import { z } from "zod";
import { ApiError } from "@/lib/errors";
import { json, requireIdempotencyKey, withTenant } from "@/lib/http";
import { renameQuoteProject } from "@/lib/quote-revisions";

export const runtime = "nodejs";
export const maxDuration = 60;

const RenameProjectSchema = z
  .object({
    expected_quote_version: z.number().int().positive(),
    project_name: z.string().trim().min(1).max(160),
  })
  .strict();

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  return withTenant(request, async (tenant) => {
    const { id } = await context.params;
    const idempotency = requireIdempotencyKey(request);
    const parsed = RenameProjectSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new ApiError(400, "VALIDATION_ERROR", "Escribe el nombre de la obra, de 1 a 160 caracteres.");
    }
    return json(await renameQuoteProject(tenant, id, parsed.data, idempotency));
  });
}
