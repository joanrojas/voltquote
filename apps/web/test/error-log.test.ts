import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { ApiError } from "../src/lib/errors";
import { toErrorResponse, withTenant } from "../src/lib/http";

const PRIVATE = {
  buyer: "Constructora Peña",
  phone: "8112345678",
  message: "10 rollos cable THW cal 12",
  price: "1288.22",
  pin: "pin-4821",
  token: "Bearer secreto-abc",
};

let log: MockInstance<typeof console.error>;

beforeEach(() => {
  log = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function request(path = "/api/rfqs/7c9e6679-7425-40de-944b-e07fc1f90ae7/lines/linea-pena/x"): Request {
  return new Request(`http://localhost${path}?buyer=${encodeURIComponent(PRIVATE.buyer)}`, {
    method: "POST",
    headers: { authorization: PRIVATE.token, "x-supervisor-pin": PRIVATE.pin },
    body: PRIVATE.message,
  });
}

function entry(): Record<string, unknown> {
  expect(log).toHaveBeenCalledTimes(1);
  expect(log.mock.calls[0]).toHaveLength(1);
  return JSON.parse(String(log.mock.calls[0]![0])) as Record<string, unknown>;
}

async function body(response: Response) {
  return (await response.json()) as { error: { code: string; message: string; reference?: string } };
}

describe("unexpected errors", () => {
  it("logs where it failed and shows the seller the same reference", async () => {
    const response = toErrorResponse(new TypeError("x is not a function"), request());
    expect(response.status).toBe(500);
    const { error } = await body(response);
    const logged = entry();

    expect(error.code).toBe("INTERNAL_ERROR");
    expect(error.reference).toMatch(/^[0-9A-F]{8}$/);
    expect(error.message).toContain(error.reference);
    expect(logged).toMatchObject({
      event: "unexpected_error",
      reference: error.reference,
      method: "POST",
      route: "/api/rfqs/:id/lines/:id/x",
      error_type: "TypeError",
    });
    expect((logged.stack as string[])[0]).toMatch(/^at .*error-log\.test\.ts:\d+:\d+\)?$/);
  });

  it("gives each error its own reference", async () => {
    const [first, second] = [new Error("a"), new Error("b")].map((error) => toErrorResponse(error, request()));
    expect((await body(first!)).error.reference).not.toBe((await body(second!)).error.reference);
  });

  it("covers a handler that throws inside a tenant request", async () => {
    const response = await withTenant(new Request("http://localhost/api/customers"), async () => {
      throw new RangeError("fuera de rango");
    });
    expect(response.status).toBe(500);
    expect(entry()).toMatchObject({
      reference: (await body(response)).error.reference,
      route: "/api/customers",
      error_type: "RangeError",
    });
  });

  it("does not log known errors, and keeps their answer", async () => {
    const known = new ApiError(429, "PIN_RATE_LIMITED", "Espera", undefined, { "Retry-After": "60" });
    const response = toErrorResponse(known, request());
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect(await body(response)).toEqual({ error: { code: "PIN_RATE_LIMITED", message: "Espera" } });
    expect(log).not.toHaveBeenCalled();
  });
});

describe("customer data and secrets stay out of the log", () => {
  const all = Object.values(PRIVATE).join(" ");
  const pgError = Object.assign(new Error(`duplicate key: ${all}`), {
    code: "23505",
    detail: `Key (whatsapp_phone)=(${PRIVATE.phone}) already exists for ${PRIVATE.buyer}`,
    parameters: Object.values(PRIVATE),
  });

  it.each<[string, unknown]>([
    ["a database error", pgError],
    ["a message that looks like a stack", new Error(`${all}\n    at ${PRIVATE.buyer} (${PRIVATE.phone}:1:2)\n${all}`)],
    ["a cause", new Error("fetch failed", { cause: Object.assign(new Error(all), { code: "ECONNRESET" }) })],
    ["a code and name set from data", Object.assign(new Error("x"), { code: PRIVATE.phone, name: PRIVATE.buyer })],
    ["a thrown text", all],
    ["a thrown object", { ...PRIVATE }],
    ["nothing", undefined],
  ])("for %s", async (_label, error) => {
    const response = toErrorResponse(error, request());
    const shown = JSON.stringify(await body(response));
    entry();
    const logged = String(log.mock.calls[0]![0]);
    for (const secret of [...Object.values(PRIVATE), "Peña", "linea-pena", "7c9e6679"]) {
      expect(logged).not.toContain(secret);
      expect(shown).not.toContain(secret);
    }
  });

  it("still names the database and network codes", () => {
    toErrorResponse(pgError, request());
    expect(entry()).toMatchObject({ error_code: "23505", cause_type: null });
    log.mockClear();
    toErrorResponse(new Error("x", { cause: Object.assign(new Error(all), { code: "ECONNRESET" }) }), request());
    expect(entry()).toMatchObject({ error_code: null, cause_type: "Error", cause_code: "ECONNRESET" });
  });
});
