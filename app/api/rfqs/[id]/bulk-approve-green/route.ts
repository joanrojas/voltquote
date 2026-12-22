import { bulkApproveGreen } from "@/lib/quote-service";
import { json, withTenant } from "@/lib/http";
import { ApiError } from "@/lib/errors";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withTenant(request, async (tenant) => {
    const { id } = await context.params;
    const body = (await request.json()) as { expected_quote_version?: number };
    if (typeof body.expected_quote_version !== "number") {
      throw new ApiError(400, "VALIDATION_ERROR", "Falta la versión de la cotización. Recarga la página e inténtalo de nuevo.");
    }
    const workspace = await bulkApproveGreen(tenant, id, body.expected_quote_version);
    return json(workspace);
  });
}
