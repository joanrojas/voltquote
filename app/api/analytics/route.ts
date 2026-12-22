import { loadOwnerDashboard } from "@/lib/analytics";
import { parseAnalyticsQuery } from "@/lib/analytics-schemas";
import { json, withTenant } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withTenant(request, async (tenant) => {
    const query = parseAnalyticsQuery(new URL(request.url).searchParams);
    const { report } = await loadOwnerDashboard(tenant, query);
    return json(report);
  });
}
