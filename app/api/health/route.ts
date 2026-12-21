import { pingPostgres } from "@/lib/store";
import { json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const databaseConfigured = Boolean(process.env.DATABASE_URL?.trim());
  if (databaseConfigured) {
    const healthy = await pingPostgres();
    if (!healthy) {
      return json({ ok: false, status: "unhealthy" }, 503);
    }
  }
  return json({
    ok: true,
    status: "ok",
    store: databaseConfigured ? "postgres" : "file",
  });
}
