import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it } from "vitest";
import { POST } from "../app/api/rfqs/route";
import { createRfq, getAuditTrail, getWorkspace, patchQuoteLine } from "../src/lib/quote-service";
import { ApiError } from "../src/lib/errors";
import { toErrorResponse } from "../src/lib/http";
import {
  PIN_MAX_FAILURES,
  pinAttemptKey,
  resetPinRateLimit,
} from "../src/lib/pin-rate-limit";
import { resolveTenant } from "../src/lib/tenant";
import {
  MAX_STORED_SANDBOX_RFQS,
  MAX_UPLOAD_BYTES,
  readRequestBytesWithinCap,
} from "../src/lib/upload-limits";
import { SANDBOX_REP_ID } from "../src/lib/types";
import { actorFromIdentity, LOCAL_DEV_DISPLAY_NAME, resolveViewerActor } from "../src/lib/viewer-identity";
import { boundStoredQuotes, getStore } from "../src/lib/store";
import { resetAll, sandboxTenant } from "./helpers";

const TEST_SUPERVISOR_PIN = `pin-${crypto.randomUUID()}`;

function vqTempDirs(): string[] {
  return readdirSync(tmpdir()).filter((name) => name.startsWith("vq-"));
}

function uploadBom(name: string, contents: BlobPart) {
  const form = new FormData();
  form.append("files", new Blob([contents]), name);
  form.append("customer_unassigned", "true");
  return POST(new Request("http://voltquote.local/api/rfqs", {
    method: "POST",
    headers: { "Idempotency-Key": crypto.randomUUID() },
    body: form,
  }));
}

describe("Tier 3 security hardening", () => {
  beforeEach(() => {
    resetAll();
    process.env.VOLTQUOTE_SUPERVISOR_PIN = TEST_SUPERVISOR_PIN;
  });

  it("rejects discount overrides above the customer-tier ceiling with 422", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "3 pastillas QO de 20", customer_erp_id: "CLI-0101" },
      "idem-discount-cap",
    );
    const line = created.quote_lines[0]!;
    await expect(
      patchQuoteLine(tenant, created.rfq.id, line.id, {
        expected_quote_version: created.quote.version,
        discount_pct: 40,
      }),
    ).rejects.toMatchObject({
      status: 422,
      code: "DISCOUNT_CEILING_EXCEEDED",
    } satisfies Partial<ApiError>);
  });

  it("allows a contractual tablerista discount that sits under the tier ceiling", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "3 pastillas QO de 20", customer_erp_id: "CLI-0482" },
      "idem-discount-ok",
    );
    const line = created.quote_lines.find((entry) => entry.matched_sku_id) ?? created.quote_lines[0]!;
    const patched = await patchQuoteLine(tenant, created.rfq.id, line.id, {
      expected_quote_version: created.quote.version,
      discount_pct: 32,
    });
    expect(patched.updated_line.discount_pct).toBe(32);
  });

  it("locks supervisor PIN attempts after 5 failures with 429 and Retry-After", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { golden_rfq_id: "GOLD-TRAP-16" }, "idem-pin-lock");
    const floorLine = created.quote_lines.find((line) => line.flags.includes("BELOW_MARGIN_FLOOR"));
    expect(floorLine).toBeTruthy();

    let version = created.quote.version;
    for (let attempt = 1; attempt <= PIN_MAX_FAILURES; attempt += 1) {
      try {
        await patchQuoteLine(tenant, created.rfq.id, floorLine!.id, {
          expected_quote_version: version,
          margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: "0000" },
        });
        throw new Error("expected PIN rejection");
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        const apiError = error as ApiError;
        if (attempt < PIN_MAX_FAILURES) {
          expect(apiError.status).toBe(403);
        } else {
          expect(apiError.status).toBe(429);
          expect(apiError.code).toBe("PIN_RATE_LIMITED");
          expect(apiError.headers?.["Retry-After"]).toBeTruthy();
          const response = toErrorResponse(apiError, new Request("http://localhost/api/rfqs"));
          expect(response.status).toBe(429);
          expect(response.headers.get("Retry-After")).toBe(apiError.headers?.["Retry-After"]);
        }
      }
    }

    await expect(
      patchQuoteLine(tenant, created.rfq.id, floorLine!.id, {
        expected_quote_version: version,
        margin_override: {
          reason_code: "COMPETITOR_MATCH",
          supervisor_pin: TEST_SUPERVISOR_PIN,
        },
      }),
    ).rejects.toMatchObject({ status: 429, code: "PIN_RATE_LIMITED" });

    resetPinRateLimit();
    const workspace = await getWorkspace(tenant, created.rfq.id);
    const unlocked = await patchQuoteLine(tenant, created.rfq.id, floorLine!.id, {
      expected_quote_version: workspace.quote.version,
      margin_override: {
        reason_code: "STRATEGIC_ACCOUNT",
        supervisor_pin: TEST_SUPERVISOR_PIN,
      },
    });
    expect(unlocked.updated_line.margin_approved_by_user_id).toBeTruthy();
    expect(pinAttemptKey(tenant.distributor_id, tenant.client_ip)).toBe(tenant.distributor_id);
    expect(pinAttemptKey(tenant.distributor_id, tenant.client_ip)).not.toContain(tenant.actor_id);
  });

  it("keeps the supervisor PIN lockout across newly created RFQs", async () => {
    const tenant = await sandboxTenant();
    const first = await createRfq(tenant, { golden_rfq_id: "GOLD-TRAP-16" }, "idem-pin-rfq-1");
    const firstFloor = first.quote_lines.find((line) => line.flags.includes("BELOW_MARGIN_FLOOR"));
    expect(firstFloor).toBeTruthy();

    for (let attempt = 1; attempt <= PIN_MAX_FAILURES; attempt += 1) {
      await expect(
        patchQuoteLine(tenant, first.rfq.id, firstFloor!.id, {
          expected_quote_version: first.quote.version,
          margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: "0000" },
        }),
      ).rejects.toMatchObject({
        status: attempt < PIN_MAX_FAILURES ? 403 : 429,
      });
    }

    const second = await createRfq(tenant, { golden_rfq_id: "GOLD-TRAP-16" }, "idem-pin-rfq-2");
    const secondFloor = second.quote_lines.find((line) => line.flags.includes("BELOW_MARGIN_FLOOR"));
    expect(secondFloor).toBeTruthy();
    await expect(
      patchQuoteLine(tenant, second.rfq.id, secondFloor!.id, {
        expected_quote_version: second.quote.version,
        margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: "0000" },
      }),
    ).rejects.toMatchObject({ status: 429, code: "PIN_RATE_LIMITED" });
  });

  it("rejects uploads larger than 5 MB with 413", async () => {
    const tenant = await sandboxTenant();
    await expect(
      createRfq(
        tenant,
        {
          files: [
            {
              name: "bom.csv",
              mime: "text/csv",
              buffer: Buffer.alloc(MAX_UPLOAD_BYTES + 1, 65),
            },
          ],
        },
        "idem-upload-413",
      ),
    ).rejects.toMatchObject({ status: 413, code: "PAYLOAD_TOO_LARGE" });
  });

  it("cleans Excel temp directories even when extraction fails", async () => {
    const tenant = await sandboxTenant();
    const before = new Set(vqTempDirs());
    await expect(
      createRfq(
        tenant,
        {
          files: [
            {
              name: "broken.xlsx",
              mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              buffer: Buffer.from("not-an-excel-file"),
            },
          ],
        },
        "idem-temp-cleanup",
      ),
    ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });
    const leaked = vqTempDirs().filter((name) => !before.has(name));
    expect(leaked).toEqual([]);
  });

  it("accepts a headerless quantity, unit, description CSV without dropping its first line", async () => {
    const response = await uploadBom("bom.csv", '10,PZA,pastilla QO 1P 20A\n"1,200",M,"cable THW, negro"\n');
    expect(response.status).toBe(201);
    expect((await response.json()).rfq_lines).toMatchObject([
      { parsed_qty: 10, parsed_uom: "PZA", raw_text: "pastilla QO 1P 20A", source_ref: { row: 1 } },
      { parsed_qty: 1200, parsed_uom: "M", raw_text: "cable THW, negro", source_ref: { row: 2 } },
    ]);
  });

  it.each([
    ["unknown.csv", "foo,bar,baz\n10,PZA,pastilla\n"],
    ["incomplete.csv", "10,PZA,pastilla\n2,M\n"],
    ["broken.csv", 'Cantidad,U.M.,Descripción\n2,M,"cable\n'],
    ["broken.xlsx", "not-an-excel-file"],
  ])("returns HTTP 400 VALIDATION_ERROR for %s", async (name, contents) => {
    const response = await uploadBom(name, contents);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
  });

  it("returns HTTP 400 VALIDATION_ERROR for a readable workbook without BOM headers", async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet("Datos").addRow([10, "PZA", "pastilla QO 1P 20A"]);
    const response = await uploadBom("unknown.xlsx", await workbook.xlsx.writeBuffer());
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
  });

  it("attributes AuditEvent.actor_id to the resolved viewer instead of a hardcoded sandbox rep", async () => {
    const viewer = actorFromIdentity({
      verified: true,
      sub: "user:4242",
      email: "ventas@norte.demo",
      name: "Ada Viewer",
      kind: "person",
      simulated: false,
    });
    const tenant = await resolveTenant(viewer);
    expect(tenant.actor_id).toBe("user:4242");
    expect(tenant.user.full_name).toBe("Mariana Ventas Internas");
    expect(tenant.user.id).toBe(SANDBOX_REP_ID);
    expect(tenant.actor_id).not.toBe(tenant.user.id);

    const created = await createRfq(tenant, { pasted_text: "3 pastillas QO de 20", customer_erp_id: "CLI-0482" }, "idem-actor");
    const line = created.quote_lines[0]!;
    await patchQuoteLine(tenant, created.rfq.id, line.id, {
      expected_quote_version: created.quote.version,
      confirm_uom: true,
    });

    const events = getAuditTrail(tenant.distributor_id);
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((event) => event.actor_id === "user:4242")).toBe(true);
    expect(events.every((event) => event.user_id === SANDBOX_REP_ID)).toBe(true);
    expect(events.every((event) => event.payload.actor_id === "user:4242")).toBe(true);
  });

  it("rejects chunked request bodies that exceed 5 MB without Content-Length", async () => {
    const payload = Buffer.alloc(MAX_UPLOAD_BYTES + 1, 65);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(payload);
        controller.close();
      },
    });
    const oversized = new Request("http://voltquote.local/api/rfqs", {
      method: "POST",
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect(oversized.headers.get("content-length")).toBeNull();
    await expect(readRequestBytesWithinCap(oversized)).rejects.toMatchObject({
      status: 413,
      code: "PAYLOAD_TOO_LARGE",
    });
  });

  it("falls back to a labeled local/dev identity outside hosted viewer mode", async () => {
    const previousAppId = process.env.CURSOR_APP_ID;
    const previousVercel = process.env.VERCEL;
    delete process.env.CURSOR_APP_ID;
    delete process.env.VERCEL;
    const actor = await resolveViewerActor(new Headers());
    expect(actor.full_name === LOCAL_DEV_DISPLAY_NAME || actor.full_name.includes("local/dev")).toBe(
      true,
    );
    expect(actor.viewer_mode).toBe("local_dev");
    if (previousAppId) process.env.CURSOR_APP_ID = previousAppId;
    if (previousVercel) process.env.VERCEL = previousVercel;
  });

  it("does not silently evict stored quotes past 120 records", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: "3 pastillas QO de 20", customer_erp_id: "CLI-0482" }, "idem-bound-seed");
    const template = getStore().rfqs.get(created.rfq.id)!;
    for (let i = 0; i < MAX_STORED_SANDBOX_RFQS + 5; i += 1) {
      const id = `extra-${i}`;
      getStore().rfqs.set(id, {
        ...template,
        rfq: {
          ...template.rfq,
          id,
          received_at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
        },
        golden_rfq_id: null,
      });
    }
    const before = getStore().rfqs.size;
    boundStoredQuotes();
    expect(getStore().rfqs.size).toBe(before);
    expect(getStore().rfqs.size).toBeGreaterThan(MAX_STORED_SANDBOX_RFQS);
    expect(getStore().rfqs.has(created.rfq.id)).toBe(true);
    expect(getStore().rfqs.has("extra-0")).toBe(true);
  });
});
