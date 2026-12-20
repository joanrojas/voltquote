import { getLostSalesSummary } from "@/lib/lost-sales";
import { json, withTenant } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withTenant(request, async (tenant) => {
    const summary = await getLostSalesSummary(tenant);
    return json(summary);
  });
}
