import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as getSession } from "../../../app/api/session/route";
import { DELETE as deleteDemo, POST as postDemo } from "../../../app/api/auth/demo/route";
import { GET as getRfqs } from "../../../app/api/rfqs/route";
import {
  DEMO_LOGIN_MAX_FAILURES,
  DEMO_SESSION_COOKIE,
  resetDemoLoginRateLimit,
  signDemoSession,
  verifyDemoSessionCookie,
} from "../../../src/lib/demo-session";
import { json, withTenant } from "../../../src/lib/http";
import { SANDBOX_REP_ID } from "../../../src/lib/types";

const ACCESS_CODE = "hosted-test-access-code";
const SESSION_SECRET = "hosted-test-session-secret";

const ORIGINAL_ENV = {
  VERCEL: process.env.VERCEL,
  CURSOR_APP_ID: process.env.CURSOR_APP_ID,
  VOLTQUOTE_DEMO_ACCESS_CODE: process.env.VOLTQUOTE_DEMO_ACCESS_CODE,
  VOLTQUOTE_SESSION_SECRET: process.env.VOLTQUOTE_SESSION_SECRET,
  NODE_ENV: process.env.NODE_ENV,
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

function cookieFrom(response: Response): string {
  const header = response.headers.get("set-cookie") ?? "";
  const match = header.match(new RegExp(`${DEMO_SESSION_COOKIE}=([^;]+)`));
  return match?.[1] ?? "";
}

async function login(code = ACCESS_CODE, ip = "203.0.113.10") {
  return postDemo(
    new Request("http://voltquote.local/api/auth/demo", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": ip,
      },
      body: JSON.stringify({ access_code: code }),
    }),
  );
}

describe("hosted demo auth", () => {
  beforeEach(() => {
    hostedEnv();
    resetDemoLoginRateLimit();
  });

  afterEach(() => {
    restoreEnv("VERCEL", ORIGINAL_ENV.VERCEL);
    restoreEnv("CURSOR_APP_ID", ORIGINAL_ENV.CURSOR_APP_ID);
    restoreEnv("VOLTQUOTE_DEMO_ACCESS_CODE", ORIGINAL_ENV.VOLTQUOTE_DEMO_ACCESS_CODE);
    restoreEnv("VOLTQUOTE_SESSION_SECRET", ORIGINAL_ENV.VOLTQUOTE_SESSION_SECRET);
    restoreEnv("NODE_ENV", ORIGINAL_ENV.NODE_ENV);
    resetDemoLoginRateLimit();
  });

  it("returns 401 with a Spanish envelope when Vercel has no cookie", async () => {
    const response = await getRfqs(new Request("http://voltquote.local/api/rfqs"));
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe("UNAUTHENTICATED");
    expect(body.error?.message).toMatch(/identidad del viewer/i);
  });

  it("accepts a valid signed demo cookie and keeps actor_id separate from the ERP UUID", async () => {
    const loginResponse = await login();
    expect(loginResponse.status).toBe(200);
    const setCookie = loginResponse.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Secure");
    const cookie = cookieFrom(loginResponse);
    expect(cookie).toBeTruthy();

    const session = await getSession(
      new Request("http://voltquote.local/api/session", {
        headers: { cookie: `${DEMO_SESSION_COOKIE}=${cookie}` },
      }),
    );
    expect(session.status).toBe(200);
    const body = (await session.json()) as { actor_id: string };
    expect(body.actor_id.startsWith("demo:")).toBe(true);
    expect(body.actor_id).not.toBe(SANDBOX_REP_ID);

    const tenantResponse = await withTenant(
      new Request("http://voltquote.local/api/session", {
        headers: { cookie: `${DEMO_SESSION_COOKIE}=${cookie}` },
      }),
      async (ctx) => json({ actor_id: ctx.actor_id, user_id: ctx.user.id }),
    );
    expect(tenantResponse.status).toBe(200);
    const tenantBody = (await tenantResponse.json()) as { actor_id: string; user_id: string };
    expect(tenantBody.actor_id).toBe(body.actor_id);
    expect(tenantBody.user_id).toBe(SANDBOX_REP_ID);
    expect(tenantBody.actor_id).not.toBe(tenantBody.user_id);
  });

  it("mints a distinct demo:<uuid> actor_id on each login and keeps valid HMAC-SHA256 cookies", async () => {
    const firstLogin = await login(ACCESS_CODE, "203.0.113.21");
    const secondLogin = await login(ACCESS_CODE, "203.0.113.22");
    expect(firstLogin.status).toBe(200);
    expect(secondLogin.status).toBe(200);

    const firstCookie = cookieFrom(firstLogin);
    const secondCookie = cookieFrom(secondLogin);
    expect(firstCookie).toBeTruthy();
    expect(secondCookie).toBeTruthy();
    expect(firstCookie).not.toBe(secondCookie);

    const firstPayload = verifyDemoSessionCookie(firstCookie);
    const secondPayload = verifyDemoSessionCookie(secondCookie);
    expect(firstPayload).not.toBeNull();
    expect(secondPayload).not.toBeNull();
    expect(firstPayload?.actor_id).toMatch(
      /^demo:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(secondPayload?.actor_id).toMatch(
      /^demo:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(firstPayload?.actor_id).not.toBe(secondPayload?.actor_id);

    const firstBody = (await firstLogin.json()) as { actor?: { actor_id?: string } };
    const secondBody = (await secondLogin.json()) as { actor?: { actor_id?: string } };
    expect(firstBody.actor?.actor_id).toBe(firstPayload?.actor_id);
    expect(secondBody.actor?.actor_id).toBe(secondPayload?.actor_id);
  });

  it("rejects a tampered or expired demo cookie with 401", async () => {
    const loginResponse = await login();
    const cookie = cookieFrom(loginResponse);
    const tampered = `${cookie.slice(0, -2)}aa`;
    const tamperedResponse = await getSession(
      new Request("http://voltquote.local/api/session", {
        headers: { cookie: `${DEMO_SESSION_COOKIE}=${tampered}` },
      }),
    );
    expect(tamperedResponse.status).toBe(401);

    const expired = signDemoSession("demo:expired-session", Date.now() - 10_000, -30);
    const expiredResponse = await getSession(
      new Request("http://voltquote.local/api/session", {
        headers: { cookie: `${DEMO_SESSION_COOKIE}=${expired}` },
      }),
    );
    expect(expiredResponse.status).toBe(401);
    const expiredBody = (await expiredResponse.json()) as { error?: { message?: string } };
    expect(expiredBody.error?.message).toMatch(/identidad del viewer/i);
  });

  it("fails closed when demo env vars are unset, even if a cookie is present", async () => {
    const loginResponse = await login();
    const cookie = cookieFrom(loginResponse);

    delete process.env.VOLTQUOTE_DEMO_ACCESS_CODE;
    const missingCode = await getSession(
      new Request("http://voltquote.local/api/session", {
        headers: { cookie: `${DEMO_SESSION_COOKIE}=${cookie}` },
      }),
    );
    expect(missingCode.status).toBe(401);

    process.env.VOLTQUOTE_DEMO_ACCESS_CODE = ACCESS_CODE;
    process.env.VOLTQUOTE_SESSION_SECRET = "";
    const emptySecret = await getSession(
      new Request("http://voltquote.local/api/session", {
        headers: { cookie: `${DEMO_SESSION_COOKIE}=${cookie}` },
      }),
    );
    expect(emptySecret.status).toBe(401);

    delete process.env.VOLTQUOTE_SESSION_SECRET;
    const unconfiguredLogin = await login();
    expect(unconfiguredLogin.status).toBe(503);
    const unconfiguredBody = (await unconfiguredLogin.json()) as { error?: { message?: string } };
    expect(unconfiguredBody.error?.message).toMatch(/no está configurada/i);
    expect(unconfiguredLogin.headers.get("set-cookie")).toBeNull();
  });

  it("locks out repeated bad access codes with 429 and clears the cookie on DELETE", async () => {
    const ip = "203.0.113.77";
    for (let attempt = 1; attempt <= DEMO_LOGIN_MAX_FAILURES; attempt += 1) {
      const response = await login("codigo-incorrecto", ip);
      expect(response.status).toBe(attempt < DEMO_LOGIN_MAX_FAILURES ? 401 : 429);
      const body = (await response.json()) as { error?: { message?: string } };
      expect(body.error?.message).toBeTruthy();
    }

    const locked = await login(ACCESS_CODE, ip);
    expect(locked.status).toBe(429);
    expect(locked.headers.get("Retry-After")).toBeTruthy();
    const lockedBody = (await locked.json()) as { error?: { code?: string; message?: string } };
    expect(lockedBody.error?.code).toBe("DEMO_LOGIN_RATE_LIMITED");
    expect(lockedBody.error?.message).toMatch(/Demasiados intentos/i);

    resetDemoLoginRateLimit();
    const loginResponse = await login(ACCESS_CODE, ip);
    expect(loginResponse.status).toBe(200);
    const cookie = cookieFrom(loginResponse);

    const logout = await deleteDemo();
    expect(logout.status).toBe(200);
    const cleared = logout.headers.get("set-cookie") ?? "";
    expect(cleared).toContain(`${DEMO_SESSION_COOKIE}=`);
    expect(cleared).toContain("Max-Age=0");
    expect(cleared).toContain("HttpOnly");

    const afterLogout = await getSession(new Request("http://voltquote.local/api/session"));
    expect(afterLogout.status).toBe(401);

    const stillValidIfSent = await getSession(
      new Request("http://voltquote.local/api/session", {
        headers: { cookie: `${DEMO_SESSION_COOKIE}=${cookie}` },
      }),
    );
    expect(stillValidIfSent.status).toBe(200);
  });

  it("rejects an invalid login payload with a Spanish 400 envelope", async () => {
    const response = await postDemo(
      new Request("http://voltquote.local/api/auth/demo", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.11" },
        body: JSON.stringify({}),
      }),
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error?: { message?: string } };
    expect(body.error?.message).toMatch(/código de acceso/i);
  });
});
