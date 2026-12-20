import { getCustomerDetail } from "@/lib/customer-service";
import { listRfqs } from "@/lib/quote-service";
import { ApiError } from "@/lib/errors";
import { json, withTenant } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return withTenant(request, async (tenant) => {
    const { id } = await context.params;
    if (!id?.trim()) {
      throw new ApiError(400, "VALIDATION_ERROR", "El identificador del comprador es obligatorio");
    }
    const detail = await getCustomerDetail(tenant, id, (ctx, customerId) =>
      listRfqs(ctx, { customer_id: customerId }),
    );
    return json(detail);
  });
}
