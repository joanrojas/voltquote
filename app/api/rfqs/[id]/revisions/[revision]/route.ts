import { z } from "zod";
import { ApiError } from "@/lib/errors";
import { json, withTenant } from "@/lib/http";
import { getQuoteRevision } from "@/lib/quote-revisions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RevisionSchema = z.coerce.number().int().positive();

export async function GET(request: Request, context: { params: Promise<{ id: string; revision: string }> }) {
  return withTenant(request, async (tenant) => {
    const { id, revision } = await context.params;
    const parsed = RevisionSchema.safeParse(revision);
    if (!parsed.success) throw new ApiError(400, "VALIDATION_ERROR", "Número de versión inválido");
    return json(await getQuoteRevision(tenant, id, parsed.data));
  });
}
