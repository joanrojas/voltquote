import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/lib/errors";
import { toErrorResponse, withTenant } from "../src/lib/http";

const CUSTOMER_NAME = "Juan Pérez";
const CUSTOMER_PHONE = "+52 81 1234 5678";
const CUSTOMER_PRICE = "1234.56";
const SUPERVISOR_PIN = "998877";
const AUTH_HEADER = "Bearer tok_secret_abc";
const COOKIE_HEADER = "vq_session=sess_secret_xyz";

function leakyError(message: string): Error {
  const error = new Error(message);
  error.stack = [
    `Error: ${message}`,
    "    at patchQuoteLine (/agent/repos/voltquote/src/lib/quote-service.ts:88:11)",
    "    at PATCH (/agent/repos/voltquote/app/api/rfqs/[id]/lines/[lineId]/route.ts:51:18)",
  ].join("\n");
  return error;
}

function loggedText(spy: ReturnType<typeof vi.spyOn>): string {
  return spy.mock.calls.map((call) => call.map((value) => String(value)).join(" ")).join("\n");
}

describe("toErrorResponse", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns the known ApiError envelope without an unexpected-error log", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const error = new ApiError(422, "DISCOUNT_CEILING_EXCEEDED", "El descuento supera el máximo permitido", {
      ceiling: 35,
    });

    const response = toErrorResponse(error, new Request("http://voltquote.local/api/rfqs/rfq-1/lines/line-1"));
    const body = (await response.json()) as { error: { code: string; message: string; details?: unknown } };

    expect(response.status).toBe(422);
    expect(body).toEqual({
      error: {
        code: "DISCOUNT_CEILING_EXCEEDED",
        message: "El descuento supera el máximo permitido",
        details: { ceiling: 35 },
      },
    });
    expect(spy).not.toHaveBeenCalled();
  });

  it("keeps Retry-After on a known 429 ApiError", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const error = new ApiError(429, "PIN_RATE_LIMITED", "Demasiados intentos de PIN. Espera e inténtalo de nuevo.", undefined, {
      "Retry-After": "60",
    });

    const response = toErrorResponse(error);
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect(await response.json()).toMatchObject({
      error: { code: "PIN_RATE_LIMITED", message: "Demasiados intentos de PIN. Espera e inténtalo de nuevo." },
    });
    expect(spy).not.toHaveBeenCalled();
  });

  it("logs one structured unexpected 500 and shows the same reference to the seller", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const request = new Request("http://voltquote.local/api/rfqs/rfq-1/lines/line-1?phone=8112345678", {
      method: "PATCH",
      headers: {
        authorization: AUTH_HEADER,
        cookie: COOKIE_HEADER,
      },
    });

    const response = toErrorResponse(leakyError("store write failed"), request);
    const body = (await response.json()) as {
      error: { code: string; message: string; reference: string };
    };

    expect(response.status).toBe(500);
    expect(body.error.code).toBe("INTERNAL_ERROR");
    expect(body.error.reference).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(body.error.message).toBe(`Error interno. Referencia: ${body.error.reference}`);

    expect(spy).toHaveBeenCalledTimes(1);
    const entry = JSON.parse(String(spy.mock.calls[0]?.[0])) as {
      event: string;
      route: string;
      error_type: string;
      stack: string;
      reference: string;
    };
    expect(entry).toMatchObject({
      event: "unexpected_api_error",
      route: "/api/rfqs/rfq-1/lines/line-1",
      error_type: "Error",
      reference: body.error.reference,
    });
    expect(entry.stack).toContain("at patchQuoteLine");
    expect(entry.stack).toContain("quote-service.ts:88:11");
    expect(entry.stack).not.toContain("store write failed");
  });

  it("omits customer data, prices, PINs, and headers from the unexpected-error log", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const secrets = `${CUSTOMER_NAME} ${CUSTOMER_PHONE} precio ${CUSTOMER_PRICE} PIN ${SUPERVISOR_PIN} ${AUTH_HEADER} ${COOKIE_HEADER}`;
    const request = new Request(
      `http://voltquote.local/api/customers?name=${encodeURIComponent(CUSTOMER_NAME)}&phone=${encodeURIComponent(CUSTOMER_PHONE)}`,
      {
        headers: {
          authorization: AUTH_HEADER,
          cookie: COOKIE_HEADER,
          "x-supervisor-pin": SUPERVISOR_PIN,
        },
      },
    );

    const thrown = leakyError(secrets);
    thrown.name = CUSTOMER_NAME;
    const response = toErrorResponse(thrown, request);
    const body = (await response.json()) as { error: { message: string; reference: string } };
    const log = loggedText(spy);

    expect(response.status).toBe(500);
    expect(body.error.message).toContain(body.error.reference);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(log).toContain(body.error.reference);
    expect(log).toContain("/api/customers");
    for (const secret of [
      CUSTOMER_NAME,
      CUSTOMER_PHONE,
      CUSTOMER_PRICE,
      SUPERVISOR_PIN,
      AUTH_HEADER,
      COOKIE_HEADER,
      "8112345678",
      secrets,
    ]) {
      expect(log).not.toContain(secret);
      expect(body.error.message).not.toContain(secret);
    }
  });

  it("does not log a thrown string or object that contains secrets", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const request = new Request("http://voltquote.local/api/rfqs");

    const stringResponse = toErrorResponse(`PIN ${SUPERVISOR_PIN} ${CUSTOMER_PHONE}`, request);
    const objectResponse = toErrorResponse(
      { name: CUSTOMER_NAME, phone: CUSTOMER_PHONE, price: CUSTOMER_PRICE, pin: SUPERVISOR_PIN },
      request,
    );

    expect(stringResponse.status).toBe(500);
    expect(objectResponse.status).toBe(500);
    expect(spy).toHaveBeenCalledTimes(2);
    const log = loggedText(spy);
    expect(log).not.toContain(SUPERVISOR_PIN);
    expect(log).not.toContain(CUSTOMER_PHONE);
    expect(log).not.toContain(CUSTOMER_NAME);
    expect(log).not.toContain(CUSTOMER_PRICE);
    const first = JSON.parse(String(spy.mock.calls[0]?.[0])) as { error_type: string };
    const second = JSON.parse(String(spy.mock.calls[1]?.[0])) as { error_type: string };
    expect(first.error_type).toBe("string");
    expect(second.error_type).toBe("object");
  });
});

describe("withTenant unexpected errors", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("logs the request path when the tenant handler throws an unknown error", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const request = new Request("http://voltquote.local/api/rfqs/rfq-9");
    const response = await withTenant(request, async () => {
      throw leakyError(`${CUSTOMER_NAME} ${CUSTOMER_PRICE}`);
    });
    const body = (await response.json()) as { error: { message: string; reference: string } };

    expect(response.status).toBe(500);
    expect(body.error.message).toBe(`Error interno. Referencia: ${body.error.reference}`);
    expect(spy).toHaveBeenCalledTimes(1);
    const entry = JSON.parse(String(spy.mock.calls[0]?.[0])) as { route: string; reference: string };
    expect(entry.route).toBe("/api/rfqs/rfq-9");
    expect(entry.reference).toBe(body.error.reference);
    expect(loggedText(spy)).not.toContain(CUSTOMER_NAME);
    expect(loggedText(spy)).not.toContain(CUSTOMER_PRICE);
  });
});
