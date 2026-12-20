import { json, withTenant } from "@/lib/http";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return withTenant(request, async (tenant) => {
    return json({
      actor: {
        full_name: tenant.user.full_name,
        email: tenant.user.email,
        role: tenant.user.role,
      },
      actor_id: tenant.actor_id,
      viewer_mode: tenant.viewer_mode,
    });
  });
}
