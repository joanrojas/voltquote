import { json, withTenant } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isExplicitLocalSandbox(): boolean {
  return (
    process.env.VOLTQUOTE_SANDBOX === "1" &&
    !process.env.DATABASE_URL?.trim() &&
    process.env.NODE_ENV !== "production"
  );
}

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
      sandbox_mode: isExplicitLocalSandbox() || tenant.viewer_mode === "local_dev",
    });
  });
}
