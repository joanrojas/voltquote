import { getWorkspace } from "@/lib/quote-service";
import { json, withTenant } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return withTenant(request, async (tenant) => {
    const { id } = await context.params;
    const workspace = await getWorkspace(tenant, id);
    return json(workspace);
  });
}
