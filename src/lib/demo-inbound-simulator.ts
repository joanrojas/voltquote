import { POST as emailInboundPost } from "../../app/api/webhooks/email/inbound/route";
import { POST as whatsappInboundPost } from "../../app/api/webhooks/whatsapp/route";
import { isDemoViewer } from "./demo-mode";
import { ApiError } from "./errors";
import {
  assertDemoSimulatorTenant,
  buildDemoInboundFixture,
  type DemoInboundScenario,
} from "./demo-inbound-fixtures";
import type { TenantContext } from "./tenant";

export interface DemoSimulatorResult {
  ok: true;
  scenario: DemoInboundScenario;
  channel: "EMAIL" | "WHATSAPP";
  rfq_id: string;
  duplicate: boolean;
  line_count: number | null;
}

function simulatorLog(event: string, fields: Record<string, string | number | boolean | null>): void {
  console.info(JSON.stringify({ event, ...fields }));
}

function firstRfqId(payload: unknown): { rfq_id: string; duplicate: boolean; line_count: number | null; channel: "EMAIL" | "WHATSAPP" } {
  if (!payload || typeof payload !== "object") {
    throw new ApiError(502, "SIMULATOR_FAILED", "El webhook simulado no devolvió una solicitud.");
  }
  const record = payload as Record<string, unknown>;
  if (typeof record.rfq_id === "string" && record.rfq_id) {
    return {
      rfq_id: record.rfq_id,
      duplicate: record.duplicate === true,
      line_count: typeof record.line_count === "number" ? record.line_count : null,
      channel: record.channel === "WHATSAPP" ? "WHATSAPP" : "EMAIL",
    };
  }
  const results = Array.isArray(record.results) ? record.results : [];
  const first = results[0];
  if (first && typeof first === "object" && typeof (first as { rfq_id?: unknown }).rfq_id === "string") {
    const row = first as { rfq_id: string; duplicate?: boolean; line_count?: number | null; channel?: string };
    return {
      rfq_id: row.rfq_id,
      duplicate: row.duplicate === true,
      line_count: typeof row.line_count === "number" ? row.line_count : null,
      channel: "WHATSAPP",
    };
  }
  throw new ApiError(502, "SIMULATOR_FAILED", "El webhook simulado no creó una solicitud en la bandeja.");
}

/**
 * Signs a demo fixture and posts it through the real webhook handlers.
 * Viewer cookies never authorize ingress; the webhook still verifies HMAC.
 */
export async function runDemoInboundSimulator(
  tenant: TenantContext,
  scenario: DemoInboundScenario,
): Promise<DemoSimulatorResult> {
  assertDemoSimulatorTenant(tenant.distributor_id);
  if (!isDemoViewer(tenant)) {
    throw new ApiError(
      403,
      "DEMO_SIMULATOR_FORBIDDEN",
      "El simulador solo está disponible en la demo de Distribuidora Eléctrica del Norte.",
    );
  }
  const fixture = buildDemoInboundFixture(scenario);
  const request = new Request(`http://voltquote.local${fixture.path}`, {
    method: "POST",
    headers: fixture.headers,
    body: fixture.body,
  });
  const response = scenario === "email" ? await emailInboundPost(request) : await whatsappInboundPost(request);
  const payload = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    const message =
      payload && typeof payload === "object" && payload !== null && "error" in payload
        ? String((payload as { error?: { message?: string } }).error?.message ?? "")
        : "";
    throw new ApiError(
      response.status,
      "SIMULATOR_WEBHOOK_REJECTED",
      message || "No se pudo entregar la solicitud simulada. Revisa la configuración del canal e inténtalo de nuevo.",
    );
  }
  const accepted = firstRfqId(payload);
  simulatorLog("demo_inbound_simulator_accepted", {
    scenario,
    channel: accepted.channel,
    distributor_id: tenant.distributor_id,
    duplicate: accepted.duplicate,
    line_count: accepted.line_count,
  });
  return {
    ok: true,
    scenario,
    channel: accepted.channel,
    rfq_id: accepted.rfq_id,
    duplicate: accepted.duplicate,
    line_count: accepted.line_count,
  };
}
