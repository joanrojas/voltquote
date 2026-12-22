import { ListRfqsQuerySchema } from "@/lib/customer-schemas";
import { ApiError } from "@/lib/errors";
import { loadFollowUp } from "@/lib/follow-up-service";
import { json, withTenant } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FollowUpQuerySchema = ListRfqsQuerySchema.pick({ customer_id: true, project: true });

export async function GET(request: Request) {
  return withTenant(request, async (tenant) => {
    const params = new URL(request.url).searchParams;
    const parsed = FollowUpQuerySchema.safeParse({
      customer_id: params.get("customer_id") ?? undefined,
      project: params.get("project") ?? undefined,
    });
    if (!parsed.success) {
      throw new ApiError(400, "VALIDATION_ERROR", "El filtro de comprador u obra es demasiado largo");
    }
    return json(await loadFollowUp(tenant, parsed.data));
  });
}
