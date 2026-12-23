import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getAnalytics } from "../../app/api/analytics/route";
import { GET as getRfq, POST as postRfq } from "../../app/api/rfqs/route";
import { GET as getRfqById } from "../../app/api/rfqs/[id]/route";
import { PATCH as patchLine } from "../../app/api/rfqs/[id]/lines/[lineId]/route";
import { GET as getSession } from "../../app/api/session/route";
import CustomersPage from "../../app/clientes/page";
import HomePage from "../../app/page";
import TableroPage from "../../app/tablero/page";
import { POST as postDemo } from "../../app/api/auth/demo/route";
import { DEMO_SESSION_COOKIE, resetDemoLoginRateLimit } from "../src/lib/demo-session";
import { requireOwnerRole, requireSupervisorRole } from "../src/lib/roles";
import { resolveTenant } from "../src/lib/tenant";
import { SANDBOX_REP_ID, SANDBOX_SUPERVISOR_ID, TENANT_B_ID } from "../src/lib/types";
import { SANDBOX_OWNER_ID, TENANT_B_REP_ID } from "../src/lib/user-directory";
import { actorFromIdentity, resolveViewerActor } from "../src/lib/viewer-identity";
import { resetAll } from "./helpers";

const ACCESS_CODE = "fnd-users-access-code";
const SESSION_SECRET = "fnd-users-session-secret";
const TEST_SUPERVISOR_PIN = `pin-${crypto.randomUUID()}`;

const identityState = vi.hoisted(() => ({
  current: null as null | {
    verified: true;
    sub: string;
    email: string;
    name: string;
    kind: "person";
    simulated: boolean;
  },
}));

vi.mock("@cursor/identity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@cursor/identity")>();
  return {
    ...actual,
    getIdentity: async (request: Request) => {
      if (identityState.current) return identityState.current;
      return actual.getIdentity(request);
    },
    requireIdentity: async (request: Request) => {
      if (identityState.current) return identityState.current;
      return actual.requireIdentity(request);
    },
  };
});

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    set: () => undefined,
  }),
}));

const ORIGINAL_ENV = {
  VERCEL: process.env.VERCEL,
  CURSOR_APP_ID: process.env.CURSOR_APP_ID,
  VOLTQUOTE_DEMO_ACCESS_CODE: process.env.VOLTQUOTE_DEMO_ACCESS_CODE,
  VOLTQUOTE_SESSION_SECRET: process.env.VOLTQUOTE_SESSION_SECRET,
  VOLTQUOTE_USER_DIRECTORY: process.env.VOLTQUOTE_USER_DIRECTORY,
  VOLTQUOTE_SUPERVISOR_PIN: process.env.VOLTQUOTE_SUPERVISOR_PIN,
};

function restoreEnv(name: keyof typeof ORIGINAL_ENV, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function hostedEnv() {
  process.env.VERCEL = "1";
  delete process.env.CURSOR_APP_ID;
  process.env.VOLTQUOTE_DEMO_ACCESS_CODE = ACCESS_CODE;
  process.env.VOLTQUOTE_SESSION_SECRET = SESSION_SECRET;
}

function person(email: string, sub: string, name = "Persona") {
  identityState.current = {
    verified: true,
    sub,
    email,
    name,
    kind: "person",
    simulated: false,
  };
}

function hostedRequest(path: string, init: RequestInit = {}) {
  return new Request(`http://voltquote.local${path}`, init);
}

async function loginDemo() {
  return postDemo(
    hostedRequest("/api/auth/demo", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.40" },
      body: JSON.stringify({ access_code: ACCESS_CODE }),
    }),
  );
}

function cookieFrom(response: Response): string {
  const header = response.headers.get("set-cookie") ?? "";
  const match = header.match(new RegExp(`${DEMO_SESSION_COOKIE}=([^;]+)`));
  return match?.[1] ?? "";
}

describe("FND-USERS identity, roles, and tenant isolation", () => {
  beforeEach(() => {
    hostedEnv();
    resetDemoLoginRateLimit();
    resetAll();
    identityState.current = null;
    process.env.VOLTQUOTE_SUPERVISOR_PIN = TEST_SUPERVISOR_PIN;
  });

  afterEach(() => {
    identityState.current = null;
    restoreEnv("VERCEL", ORIGINAL_ENV.VERCEL);
    restoreEnv("CURSOR_APP_ID", ORIGINAL_ENV.CURSOR_APP_ID);
    restoreEnv("VOLTQUOTE_DEMO_ACCESS_CODE", ORIGINAL_ENV.VOLTQUOTE_DEMO_ACCESS_CODE);
    restoreEnv("VOLTQUOTE_SESSION_SECRET", ORIGINAL_ENV.VOLTQUOTE_SESSION_SECRET);
    restoreEnv("VOLTQUOTE_USER_DIRECTORY", ORIGINAL_ENV.VOLTQUOTE_USER_DIRECTORY);
    restoreEnv("VOLTQUOTE_SUPERVISOR_PIN", ORIGINAL_ENV.VOLTQUOTE_SUPERVISOR_PIN);
    resetDemoLoginRateLimit();
  });

  it("resolves distributor, person, and role from the verified identity, not the request body", async () => {
    person("supervisor@norte.demo", "user:9001", "Nombre del token");
    const tenant = await resolveTenant(
      actorFromIdentity({
        verified: true,
        sub: "user:9001",
        email: "supervisor@norte.demo",
        name: "Nombre del token",
        kind: "person",
        simulated: false,
      }),
    );
    expect(tenant.distributor_id).toBe(SANDBOX_DISTRIBUTOR_ID);
    expect(tenant.user.id).toBe(SANDBOX_SUPERVISOR_ID);
    expect(tenant.user.role).toBe("SUPERVISOR");
    expect(tenant.user.full_name).toBe("Carlos Supervisor");
    expect(tenant.actor_id).toBe("user:9001");
    expect(tenant.actor_id).not.toBe(tenant.user.id);

    const session = await getSession(
      hostedRequest("/api/session", {
        headers: {
          "content-type": "application/json",
          "x-voltquote-distributor-id": TENANT_B_ID,
          "x-voltquote-user-id": TENANT_B_REP_ID,
        },
      }),
    );
    expect(session.status).toBe(200);
    const body = (await session.json()) as { actor: { role: string; email: string }; actor_id: string };
    expect(body.actor.role).toBe("SUPERVISOR");
    expect(body.actor.email).toBe("supervisor@norte.demo");
    expect(body.actor_id).toBe("user:9001");
  });

  it("keeps the demo access code on the demo tenant seller and ignores spoofed tenant headers", async () => {
    const loginResponse = await loginDemo();
    expect(loginResponse.status).toBe(200);
    const cookie = cookieFrom(loginResponse);
    const session = await getSession(
      hostedRequest("/api/session", {
        headers: {
          cookie: `${DEMO_SESSION_COOKIE}=${cookie}`,
          "x-voltquote-distributor-id": TENANT_B_ID,
        },
      }),
    );
    expect(session.status).toBe(200);
    const body = (await session.json()) as { actor: { role: string }; actor_id: string };
    expect(body.actor.role).toBe("REP");
    expect(body.actor_id.startsWith("demo:")).toBe(true);
    expect(body.actor_id).not.toBe(SANDBOX_REP_ID);

    const tenant = await resolveTenant({
      actor_id: body.actor_id,
      email: "demo@viewer.invalid",
      full_name: "Demo VoltQuote",
      viewer_mode: "hosted",
      simulated: false,
    });
    expect(tenant.distributor_id).toBe(SANDBOX_DISTRIBUTOR_ID);
    expect(tenant.user.id).toBe(SANDBOX_REP_ID);
    expect(tenant.distributor_id).not.toBe(TENANT_B_ID);
  });

  it("fails closed when hosted resolveTenant is called without a verified viewer", async () => {
    await expect(resolveTenant()).rejects.toMatchObject({
      status: 401,
      code: "UNAUTHENTICATED",
    });

    delete process.env.VERCEL;
    delete process.env.CURSOR_APP_ID;
    const local = await resolveTenant();
    expect(local.actor_id).toBe("local-dev");
    expect(local.user.id).toBe(SANDBOX_REP_ID);
    expect(local.user.role).toBe("REP");
  });

  it("fails closed for unknown and inactive hosted identities", async () => {
    person("desconocido@example.com", "user:4040", "Desconocido");
    await expect(resolveViewerActor(new Headers())).rejects.toMatchObject({
      status: 401,
      code: "UNAUTHENTICATED",
    });
    const unknownApi = await getRfq(hostedRequest("/api/rfqs"));
    expect(unknownApi.status).toBe(401);

    person("inactivo@norte.demo", "user:4041", "Inactivo");
    await expect(resolveTenant(actorFromIdentity(identityState.current!))).rejects.toMatchObject({
      status: 401,
      code: "UNAUTHENTICATED",
    });
    const inactiveApi = await getSession(hostedRequest("/api/session"));
    expect(inactiveApi.status).toBe(401);
  });

  it("renders the signed-out page for unknown or inactive people without HTTP 401", async () => {
    person("desconocido@example.com", "user:5050", "Desconocido");
    const home = renderToStaticMarkup(await HomePage());
    expect(home).toContain("Inicia sesión");
    expect(home).toContain("inbox-signed-out");
    expect(home).not.toMatch(/UNAUTHENTICATED|401/);

    person("inactivo@norte.demo", "user:5051", "Inactivo");
    const customers = renderToStaticMarkup(await CustomersPage());
    expect(customers).toContain("Inicia sesión");
    expect(customers).toContain("clientes-signed-out");
    expect(customers).not.toMatch(/UNAUTHENTICATED|401/);

    const tablero = renderToStaticMarkup(await TableroPage({ searchParams: Promise.resolve({}) }));
    expect(tablero).toContain("tablero-signed-out");
    expect(tablero).toContain("Inicia sesión");
    expect(tablero).not.toMatch(/UNAUTHENTICATED|401|Monto cotizado/);
  });

  it("enforces seller, supervisor, and owner roles on the server", async () => {
    const seller = await resolveTenant(
      actorFromIdentity({
        verified: true,
        sub: "user:1",
        email: "ventas@norte.demo",
        name: "Seller",
        kind: "person",
        simulated: false,
      }),
    );
    const supervisor = await resolveTenant(
      actorFromIdentity({
        verified: true,
        sub: "user:2",
        email: "supervisor@norte.demo",
        name: "Supervisor",
        kind: "person",
        simulated: false,
      }),
    );
    const owner = await resolveTenant(
      actorFromIdentity({
        verified: true,
        sub: "user:3",
        email: "dueno@norte.demo",
        name: "Owner",
        kind: "person",
        simulated: false,
      }),
    );

    expect(seller.user.role).toBe("REP");
    expect(supervisor.user.role).toBe("SUPERVISOR");
    expect(owner.user.role).toBe("OWNER");
    expect(owner.user.id).toBe(SANDBOX_OWNER_ID);

    expect(() => requireSupervisorRole(seller)).toThrow(/supervisor o el dueño/);
    expect(() => requireSupervisorRole(supervisor)).not.toThrow();
    expect(() => requireOwnerRole(seller)).toThrow(/dueño/);
    expect(() => requireOwnerRole(supervisor)).toThrow(/dueño/);
    expect(() => requireOwnerRole(owner)).not.toThrow();

    person("ventas@norte.demo", "user:1", "Seller");
    const sellerAnalytics = await getAnalytics(hostedRequest("/api/analytics"));
    expect(sellerAnalytics.status).toBe(403);
    const sellerBody = (await sellerAnalytics.json()) as { error?: { message?: string } };
    expect(sellerBody.error?.message).toMatch(/dueño/);

    person("dueno@norte.demo", "user:3", "Owner");
    const ownerAnalytics = await getAnalytics(hostedRequest("/api/analytics"));
    expect(ownerAnalytics.status).toBe(200);
  });

  it("blocks a hosted seller from a supervisor PIN override and still lets a supervisor use the PIN", async () => {
    person("ventas@norte.demo", "user:31", "Seller");
    const created = await postRfq(
      hostedRequest("/api/rfqs", {
        method: "POST",
        headers: { "content-type": "application/json", "Idempotency-Key": "fnd-users-margin-seller" },
        body: JSON.stringify({ golden_rfq_id: "GOLD-TRAP-16" }),
      }),
    );
    expect(created.status).toBe(201);
    const workspace = (await created.json()) as {
      rfq: { id: string };
      quote: { version: number };
      quote_lines: Array<{ id: string; flags: string[] }>;
    };
    const floorLine = workspace.quote_lines.find((line) => line.flags.includes("BELOW_MARGIN_FLOOR"));
    expect(floorLine).toBeTruthy();

    const sellerOverride = await patchLine(
      hostedRequest(`/api/rfqs/${workspace.rfq.id}/lines/${floorLine!.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expected_quote_version: workspace.quote.version,
          margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: TEST_SUPERVISOR_PIN },
        }),
      }),
      { params: Promise.resolve({ id: workspace.rfq.id, lineId: floorLine!.id }) },
    );
    expect(sellerOverride.status).toBe(403);
    const sellerBody = (await sellerOverride.json()) as { error?: { message?: string } };
    expect(sellerBody.error?.message).toMatch(/supervisor o el dueño/);

    person("supervisor@norte.demo", "user:32", "Supervisor");
    const supervisorOverride = await patchLine(
      hostedRequest(`/api/rfqs/${workspace.rfq.id}/lines/${floorLine!.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expected_quote_version: workspace.quote.version,
          margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: TEST_SUPERVISOR_PIN },
        }),
      }),
      { params: Promise.resolve({ id: workspace.rfq.id, lineId: floorLine!.id }) },
    );
    expect(supervisorOverride.status).toBe(200);

    person("ventas@norte.demo", "user:31", "Seller");
    const plainTypeOverride = await patchLine(
      hostedRequest(`/api/rfqs/${workspace.rfq.id}/lines/${floorLine!.id}`, {
        method: "PATCH",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify({
          expected_quote_version: workspace.quote.version,
          margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: TEST_SUPERVISOR_PIN },
        }),
      }),
      { params: Promise.resolve({ id: workspace.rfq.id, lineId: floorLine!.id }) },
    );
    expect(plainTypeOverride.status).toBe(403);

    const trailingSlashOverride = await patchLine(
      hostedRequest(`/api/rfqs/${workspace.rfq.id}/lines/${floorLine!.id}/`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expected_quote_version: workspace.quote.version,
          margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: TEST_SUPERVISOR_PIN },
        }),
      }),
      { params: Promise.resolve({ id: workspace.rfq.id, lineId: floorLine!.id }) },
    );
    expect(trailingSlashOverride.status).toBe(403);
  });

  it("keeps the demo access-code PIN override on the demo tenant", async () => {
    const loginResponse = await loginDemo();
    const cookie = cookieFrom(loginResponse);
    const created = await postRfq(
      hostedRequest("/api/rfqs", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": "fnd-users-margin-demo",
          cookie: `${DEMO_SESSION_COOKIE}=${cookie}`,
        },
        body: JSON.stringify({ golden_rfq_id: "GOLD-TRAP-16" }),
      }),
    );
    expect(created.status).toBe(201);
    const workspace = (await created.json()) as {
      rfq: { id: string; distributor_id: string };
      quote: { version: number };
      quote_lines: Array<{ id: string; flags: string[] }>;
    };
    expect(workspace.rfq.distributor_id).toBe(SANDBOX_DISTRIBUTOR_ID);
    const floorLine = workspace.quote_lines.find((line) => line.flags.includes("BELOW_MARGIN_FLOOR"));
    expect(floorLine).toBeTruthy();

    const demoOverride = await patchLine(
      hostedRequest(`/api/rfqs/${workspace.rfq.id}/lines/${floorLine!.id}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          cookie: `${DEMO_SESSION_COOKIE}=${cookie}`,
        },
        body: JSON.stringify({
          expected_quote_version: workspace.quote.version,
          margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: TEST_SUPERVISOR_PIN },
        }),
      }),
      { params: Promise.resolve({ id: workspace.rfq.id, lineId: floorLine!.id }) },
    );
    expect(demoOverride.status).toBe(200);
  });

  it("stops Tenant A from reading or changing Tenant B", async () => {
    person("ventas@norte.demo", "user:11", "Seller A");
    const created = await postRfq(
      hostedRequest("/api/rfqs", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": "fnd-users-a-1",
          "x-voltquote-distributor-id": TENANT_B_ID,
        },
        body: JSON.stringify({
          pasted_text: "3 pastillas QO de 20",
          customer_unassigned: true,
        }),
      }),
    );
    expect(created.status).toBeLessThan(300);
    const createdBody = (await created.json()) as { rfq: { id: string; distributor_id: string } };
    expect(createdBody.rfq.distributor_id).toBe(SANDBOX_DISTRIBUTOR_ID);

    person("otro@tenant.demo", "user:22", "Seller B");
    const tenantBSession = await getSession(hostedRequest("/api/session"));
    expect(tenantBSession.status).toBe(200);
    const tenantBBody = (await tenantBSession.json()) as { actor: { email: string; role: string } };
    expect(tenantBBody.actor.email).toBe("otro@tenant.demo");

    const tenantBList = await getRfq(hostedRequest("/api/rfqs"));
    expect(tenantBList.status).toBe(200);
    const tenantBItems = (await tenantBList.json()) as { items: Array<{ rfq: { id: string } }> };
    expect(tenantBItems.items.some((item) => item.rfq.id === createdBody.rfq.id)).toBe(false);

    const stolen = await getRfqById(hostedRequest(`/api/rfqs/${createdBody.rfq.id}`), {
      params: Promise.resolve({ id: createdBody.rfq.id }),
    });
    expect(stolen.status).toBe(404);

    const tenantB = await resolveTenant(
      actorFromIdentity({
        verified: true,
        sub: "user:22",
        email: "otro@tenant.demo",
        name: "Seller B",
        kind: "person",
        simulated: false,
      }),
    );
    expect(tenantB.distributor_id).toBe(TENANT_B_ID);
    expect(tenantB.user.id).toBe(TENANT_B_REP_ID);
  });
});
