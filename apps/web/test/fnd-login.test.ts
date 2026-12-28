import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getAudit } from "../../app/api/auth/audit/route";
import { POST as startOtp } from "../../app/api/auth/otp/start/route";
import { GET as stubOtp } from "../../app/api/auth/otp/stub/route";
import { POST as verifyOtp } from "../../app/api/auth/otp/verify/route";
import { DELETE as removePerson, GET as getTeam, PATCH as patchTeam, POST as addPerson } from "../../app/api/auth/team/route";
import { POST as assignCustomer } from "../../app/api/rfqs/[id]/customer/route";
import { GET as getRfqs, POST as postRfq } from "../../app/api/rfqs/route";
import { GET as getSession } from "../../app/api/session/route";
import EquipoPage from "../../app/equipo/page";
import HomePage from "../../app/page";
import {
  OTP_MAX_FAILURES,
  PERSONAL_SESSION_COOKIE,
  resetAuthStub,
  resetOtpRateLimit,
  setAuthFetch,
  signPersonalSession,
} from "../src/lib/demo-session";
import { SANDBOX_REP_ID, TENANT_B_ID } from "../src/lib/types";
import { SANDBOX_OWNER_ID, resetTeamDirectory } from "../src/lib/user-directory";
import { resetAll } from "./helpers";

const SESSION_SECRET = "fnd-login-session-secret";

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
  VOLTQUOTE_SESSION_SECRET: process.env.VOLTQUOTE_SESSION_SECRET,
  VOLTQUOTE_AUTH_STUB: process.env.VOLTQUOTE_AUTH_STUB,
  VOLTQUOTE_HOSTED_E2E: process.env.VOLTQUOTE_HOSTED_E2E,
  VOLTQUOTE_STORE: process.env.VOLTQUOTE_STORE,
  SUPABASE_URL: process.env.SUPABASE_URL,
  SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  VERCEL_ENV: process.env.VERCEL_ENV,
};

function restoreEnv(name: keyof typeof ORIGINAL_ENV, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function hostedEnv() {
  delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
  process.env.CURSOR_APP_ID = "fnd-login-hosted";
  process.env.VOLTQUOTE_SESSION_SECRET = SESSION_SECRET;
  process.env.VOLTQUOTE_AUTH_STUB = "1";
  process.env.VOLTQUOTE_STORE = "file";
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

function cookieFrom(response: Response): string {
  const header = response.headers.get("set-cookie") ?? "";
  const match = header.match(new RegExp(`${PERSONAL_SESSION_COOKIE}=([^;]+)`));
  return match?.[1] ?? "";
}

async function start(email: string, headers: Record<string, string> = {}) {
  return startOtp(
    hostedRequest("/api/auth/otp/start", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ email }),
    }),
  );
}

async function stubCode(email: string): Promise<string> {
  const response = await stubOtp(hostedRequest(`/api/auth/otp/stub?email=${encodeURIComponent(email)}`));
  expect(response.status).toBe(200);
  const body = (await response.json()) as { token: string };
  return body.token;
}

async function verify(email: string, token: string, headers: Record<string, string> = {}) {
  return verifyOtp(
    hostedRequest("/api/auth/otp/verify", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ email, token }),
    }),
  );
}

async function loginSeller(email = "ventas@norte.demo") {
  const started = await start(email);
  expect(started.status).toBe(200);
  const token = await stubCode(email);
  const verified = await verify(email, token);
  expect(verified.status).toBe(200);
  return cookieFrom(verified);
}

describe("FND-LOGIN personal sign-in and team list", () => {
  beforeEach(() => {
    hostedEnv();
    resetAll();
    resetTeamDirectory();
    resetOtpRateLimit();
    resetAuthStub();
    identityState.current = null;
  });

  afterEach(() => {
    identityState.current = null;
    restoreEnv("VERCEL", ORIGINAL_ENV.VERCEL);
    restoreEnv("CURSOR_APP_ID", ORIGINAL_ENV.CURSOR_APP_ID);
    restoreEnv("VOLTQUOTE_SESSION_SECRET", ORIGINAL_ENV.VOLTQUOTE_SESSION_SECRET);
    restoreEnv("VOLTQUOTE_AUTH_STUB", ORIGINAL_ENV.VOLTQUOTE_AUTH_STUB);
    restoreEnv("VOLTQUOTE_HOSTED_E2E", ORIGINAL_ENV.VOLTQUOTE_HOSTED_E2E);
    restoreEnv("VOLTQUOTE_STORE", ORIGINAL_ENV.VOLTQUOTE_STORE);
    restoreEnv("SUPABASE_URL", ORIGINAL_ENV.SUPABASE_URL);
    restoreEnv("SUPABASE_ANON_KEY", ORIGINAL_ENV.SUPABASE_ANON_KEY);
    restoreEnv("SUPABASE_SERVICE_ROLE_KEY", ORIGINAL_ENV.SUPABASE_SERVICE_ROLE_KEY);
    restoreEnv("VERCEL_ENV", ORIGINAL_ENV.VERCEL_ENV);
    resetTeamDirectory();
    resetOtpRateLimit();
    resetAuthStub();
  });

  it("signs a seller in with email and a one-time code and keeps actor_id separate from the ERP UUID", async () => {
    const cookie = await loginSeller();
    expect(cookie).toBeTruthy();
    const session = await getSession(
      hostedRequest("/api/session", { headers: { cookie: `${PERSONAL_SESSION_COOKIE}=${cookie}` } }),
    );
    expect(session.status).toBe(200);
    const body = (await session.json()) as {
      actor: { full_name: string; email: string; role: string };
      actor_id: string;
    };
    expect(body.actor.full_name).toBe("Mariana Ventas Internas");
    expect(body.actor.email).toBe("ventas@norte.demo");
    expect(body.actor.role).toBe("REP");
    expect(body.actor_id.startsWith("otp:")).toBe(true);
    expect(body.actor_id).not.toBe(SANDBOX_REP_ID);
  });

  it("shows the seller name on quotes and audit after personal sign-in", async () => {
    const cookie = await loginSeller();
    const created = await postRfq(
      hostedRequest("/api/rfqs", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": "fnd-login-name-1",
          cookie: `${PERSONAL_SESSION_COOKIE}=${cookie}`,
        },
        body: JSON.stringify({ pasted_text: "3 pastillas QO de 20", customer_unassigned: true }),
      }),
    );
    expect(created.status).toBeLessThan(300);
    const workspace = (await created.json()) as {
      actor: { full_name: string };
      rfq: { id: string; distributor_id: string };
      quote: { version: number };
    };
    expect(workspace.actor.full_name).toBe("Mariana Ventas Internas");
    expect(workspace.rfq.distributor_id).toBe(SANDBOX_DISTRIBUTOR_ID);

    const assigned = await assignCustomer(
      hostedRequest(`/api/rfqs/${workspace.rfq.id}/customer`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `${PERSONAL_SESSION_COOKIE}=${cookie}`,
        },
        body: JSON.stringify({ expected_quote_version: workspace.quote.version, customer_id: "cust-CLI-0482" }),
      }),
      { params: Promise.resolve({ id: workspace.rfq.id }) },
    );
    expect(assigned.status).toBe(200);

    const listed = await getRfqs(hostedRequest("/api/rfqs", { headers: { cookie: `${PERSONAL_SESSION_COOKIE}=${cookie}` } }));
    expect(listed.status).toBe(200);
    const listBody = (await listed.json()) as { items: Array<{ assigned_user_name: string | null }> };
    expect(listBody.items.some((item) => item.assigned_user_name === "Mariana Ventas Internas")).toBe(true);

    person("dueno@norte.demo", "user:owner", "Owner");
    const audit = await getAudit(hostedRequest("/api/auth/audit"));
    expect(audit.status).toBe(200);
    const auditBody = (await audit.json()) as { events: Array<{ actor_name: string; actor_id?: string }> };
    expect(auditBody.events.some((event) => event.actor_name === "Mariana Ventas Internas")).toBe(true);
    expect(JSON.stringify(auditBody)).not.toMatch(/otp:/);
  });

  it("rejects an expired personal session and a tampered cookie", async () => {
    const expired = signPersonalSession("otp:expired-session", "ventas@norte.demo", Date.now() - 10_000, -30);
    const expiredResponse = await getSession(
      hostedRequest("/api/session", { headers: { cookie: `${PERSONAL_SESSION_COOKIE}=${expired}` } }),
    );
    expect(expiredResponse.status).toBe(401);

    const cookie = await loginSeller();
    const tampered = `${cookie.slice(0, -2)}aa`;
    const tamperedResponse = await getSession(
      hostedRequest("/api/session", { headers: { cookie: `${PERSONAL_SESSION_COOKIE}=${tampered}` } }),
    );
    expect(tamperedResponse.status).toBe(401);
  });

  it("locks out repeated wrong codes without trusting X-Forwarded-For alone", async () => {
    const email = "ventas@norte.demo";
    await start(email, { "x-forwarded-for": "198.51.100.10" });
    for (let attempt = 1; attempt <= OTP_MAX_FAILURES; attempt += 1) {
      const response = await verify(email, "000000", { "x-forwarded-for": `198.51.100.${attempt}` });
      expect(response.status).toBe(attempt < OTP_MAX_FAILURES ? 401 : 429);
      const body = (await response.json()) as { error?: { message?: string; code?: string } };
      expect(body.error?.message).toBeTruthy();
      expect(JSON.stringify(body)).not.toMatch(/000000/);
    }
    const locked = await verify(email, "123456", { "x-real-ip": "203.0.113.9" });
    expect(locked.status).toBe(429);
    const lockedBody = (await locked.json()) as { error?: { code?: string } };
    expect(lockedBody.error?.code).toBe("OTP_RATE_LIMITED");
  });

  it("lets the owner add a person, change role and discount, and remove access at once", async () => {
    person("dueno@norte.demo", "user:owner-1", "Owner");
    const added = await addPerson(
      hostedRequest("/api/auth/team", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "nueva@norte.demo",
          full_name: "Nueva Vendedora",
          role: "REP",
          max_discount_override_pct: 2,
        }),
      }),
    );
    expect(added.status).toBe(201);
    const addedBody = (await added.json()) as { person: { id: string; role: string } };
    expect(addedBody.person.role).toBe("REP");

    const patched = await patchTeam(
      hostedRequest("/api/auth/team", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          user_id: addedBody.person.id,
          role: "SUPERVISOR",
          max_discount_override_pct: 8,
        }),
      }),
    );
    expect(patched.status).toBe(200);
    const patchedBody = (await patched.json()) as { person: { role: string; max_discount_override_pct: number } };
    expect(patchedBody.person.role).toBe("SUPERVISOR");
    expect(patchedBody.person.max_discount_override_pct).toBe(8);

    identityState.current = null;
    const cookie = await loginSeller("nueva@norte.demo");
    const beforeRemoval = await getSession(
      hostedRequest("/api/session", { headers: { cookie: `${PERSONAL_SESSION_COOKIE}=${cookie}` } }),
    );
    expect(beforeRemoval.status).toBe(200);
    const beforeBody = (await beforeRemoval.json()) as { actor: { full_name: string; role: string } };
    expect(beforeBody.actor.full_name).toBe("Nueva Vendedora");
    expect(beforeBody.actor.role).toBe("SUPERVISOR");

    person("dueno@norte.demo", "user:owner-1", "Owner");
    const removed = await removePerson(
      hostedRequest("/api/auth/team", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ user_id: addedBody.person.id }),
      }),
    );
    expect(removed.status).toBe(200);

    identityState.current = null;
    const afterRemoval = await getSession(
      hostedRequest("/api/session", { headers: { cookie: `${PERSONAL_SESSION_COOKIE}=${cookie}` } }),
    );
    expect(afterRemoval.status).toBe(401);

    const home = renderToStaticMarkup(await HomePage());
    expect(home).toContain("inbox-signed-out");
    expect(home).not.toMatch(/UNAUTHENTICATED|401/);
  });

  it("blocks sellers from the team list and stops Tenant A from changing Tenant B", async () => {
    person("ventas@norte.demo", "user:seller", "Seller");
    const sellerTeam = await getTeam(hostedRequest("/api/auth/team"));
    expect(sellerTeam.status).toBe(403);

    const sellerPage = renderToStaticMarkup(await EquipoPage());
    expect(sellerPage).toContain("equipo-forbidden");
    expect(sellerPage).not.toMatch(/UNAUTHENTICATED|401/);

    person("dueno@norte.demo", "user:owner-2", "Owner");
    const tenantBPatch = await patchTeam(
      hostedRequest("/api/auth/team", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-voltquote-distributor-id": TENANT_B_ID,
        },
        body: JSON.stringify({
          user_id: "00000000-0000-4000-8000-000000000199",
          role: "OWNER",
        }),
      }),
    );
    expect(tenantBPatch.status).toBe(404);

    const team = await getTeam(hostedRequest("/api/auth/team"));
    const teamBody = (await team.json()) as { people: Array<{ email: string }> };
    expect(teamBody.people.some((entry) => entry.email === "otro@tenant.demo")).toBe(false);
    expect(teamBody.people.some((entry) => entry.email === "dueno@norte.demo")).toBe(true);
    expect(SANDBOX_OWNER_ID).toBeTruthy();
  });

  it("renders the signed-out team page without HTTP 401", async () => {
    const page = renderToStaticMarkup(await EquipoPage());
    expect(page).toContain("equipo-signed-out");
    expect(page).toContain("Inicia sesión");
    expect(page).not.toMatch(/UNAUTHENTICATED|401/);
  });

  it("hides the stub inbox on Vercel even when the stub flag is on", async () => {
    process.env.VOLTQUOTE_AUTH_STUB = "1";
    process.env.VERCEL = "1";
    const stub = await stubOtp(hostedRequest("/api/auth/otp/stub?email=ventas%40norte.demo"));
    expect(stub.status).toBe(404);
    const { assertPersonalAuthConfigured } = await import("../src/lib/demo-session");
    expect(() => assertPersonalAuthConfigured()).toThrow(/acceso por correo no está configurado|acceso personal no está configurado/i);

    delete process.env.VERCEL;
    process.env.VERCEL_ENV = "production";
    const stubProd = await stubOtp(hostedRequest("/api/auth/otp/stub?email=ventas%40norte.demo"));
    expect(stubProd.status).toBe(404);
  });

  it("returns the same start response when a member send fails and when the email is unknown", async () => {
    delete process.env.VOLTQUOTE_AUTH_STUB;
    delete process.env.VOLTQUOTE_HOSTED_E2E;
    process.env.SUPABASE_URL = "https://auth.example.test";
    process.env.SUPABASE_ANON_KEY = "anon-test-key";
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 500 }));
    setAuthFetch(fetchSpy as unknown as typeof fetch);

    const member = await start("ventas@norte.demo");
    const unknown = await start("nadie@example.com");
    expect(member.status).toBe(200);
    expect(unknown.status).toBe(200);
    const memberBody = await member.json();
    const unknownBody = await unknown.json();
    expect(memberBody).toEqual(unknownBody);
    expect(memberBody).toEqual({
      ok: true,
      message: "Si el correo está en el equipo, te enviamos un código. Revisa tu bandeja.",
    });
    expect(fetchSpy).toHaveBeenCalled();
  });

  it("provisions a Supabase Auth user on the server when the owner adds a person", async () => {
    delete process.env.VOLTQUOTE_AUTH_STUB;
    process.env.SUPABASE_URL = "https://auth.example.test";
    process.env.SUPABASE_ANON_KEY = "anon-test-key";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(url).toBe("https://auth.example.test/auth/v1/admin/users");
      expect(init?.headers).toMatchObject({
        Authorization: "Bearer service-role-test-key",
      });
      const payload = JSON.parse(String(init?.body ?? "{}")) as { email?: string };
      expect(payload.email).toBe("nueva@norte.demo");
      return new Response("{}", { status: 422 });
    });
    setAuthFetch(fetchSpy as unknown as typeof fetch);
    person("dueno@norte.demo", "user:owner-provision", "Owner");
    const added = await addPerson(
      hostedRequest("/api/auth/team", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "nueva@norte.demo",
          full_name: "Nueva Vendedora",
          role: "REP",
          max_discount_override_pct: 2,
        }),
      }),
    );
    expect(added.status).toBe(201);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("does not call Supabase when the stub is on, and never puts the code in the start response", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 500 }));
    setAuthFetch(fetchSpy as unknown as typeof fetch);
    const started = await start("ventas@norte.demo");
    expect(started.status).toBe(200);
    const body = (await started.json()) as { message?: string; token?: string };
    expect(body.token).toBeUndefined();
    expect(JSON.stringify(body)).not.toMatch(/\d{6}/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("verifies a mocked Supabase OTP without sending a real email", async () => {
    delete process.env.VOLTQUOTE_AUTH_STUB;
    process.env.SUPABASE_URL = "https://auth.example.test";
    process.env.SUPABASE_ANON_KEY = "anon-test-key";
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const payload = JSON.parse(String(init?.body ?? "{}")) as { email?: string; token?: string };
      expect(payload.email).toBe("ventas@norte.demo");
      if (url.endsWith("/auth/v1/otp")) {
        return new Response("{}", { status: 200 });
      }
      if (url.endsWith("/auth/v1/verify")) {
        expect(payload.token).toBe("654321");
        return new Response(JSON.stringify({ user: { id: "supabase-user-1", email: "ventas@norte.demo" } }), {
          status: 200,
        });
      }
      return new Response("{}", { status: 404 });
    });
    setAuthFetch(fetchSpy as unknown as typeof fetch);

    const started = await start("ventas@norte.demo");
    expect(started.status).toBe(200);
    const verified = await verify("ventas@norte.demo", "654321");
    expect(verified.status).toBe(200);
    const cookie = cookieFrom(verified);
    const session = await getSession(
      hostedRequest("/api/session", { headers: { cookie: `${PERSONAL_SESSION_COOKIE}=${cookie}` } }),
    );
    expect(session.status).toBe(200);
    const body = (await session.json()) as { actor_id: string; actor: { full_name: string } };
    expect(body.actor_id).toBe("otp:supabase-user-1");
    expect(body.actor.full_name).toBe("Mariana Ventas Internas");
    expect(fetchSpy).toHaveBeenCalled();
  });
});
