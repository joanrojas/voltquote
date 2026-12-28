import { json, withTenant } from "@/lib/http";
import { getAuditTrail } from "@/lib/quote-service";
import { directoryDisplayName, ensureTeamDirectoryLoaded } from "@/lib/user-directory";
import { hydrateStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withTenant(request, async (tenant) => {
    await ensureTeamDirectoryLoaded();
    await hydrateStore(tenant.distributor_id);
    const events = getAuditTrail(tenant.distributor_id)
      .slice(-20)
      .reverse()
      .map((event) => {
        const payloadName = typeof event.payload?.actor_name === "string" ? event.payload.actor_name : null;
        const directoryName = event.user_id ? directoryDisplayName(tenant.distributor_id, event.user_id) : null;
        return {
          id: event.id,
          action: event.action,
          created_at: event.created_at,
          actor_name: payloadName || directoryName || "Persona del equipo",
        };
      });
    return json({ events });
  });
}
