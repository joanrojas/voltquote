import { pingPostgres } from "@/lib/store";
import { json, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request?: Request) {
  try {
    const databaseConfigured = Boolean(process.env.DATABASE_URL?.trim());
    // Also false in production with no DATABASE_URL and no explicit file store.
    if (!(await pingPostgres())) {
      return json({ ok: false, status: "unhealthy" }, 503);
    }
    return json({
      ok: true,
      status: "ok",
      store: databaseConfigured ? "postgres" : "file",
    });
  } catch (error) {
    return toErrorResponse(error, request);
  }
}
