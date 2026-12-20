import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { beforeEach, describe, expect, it } from "vitest";
import { createRfq, getAuditTrail, getWorkspace, patchQuoteLine } from "../src/lib/quote-service";
import { ApiError } from "../src/lib/errors";
import { toErrorResponse } from "../src/lib/http";
import {
  PIN_MAX_FAILURES,
  pinAttemptKey,
  resetPinRateLimit,
} from "../src/lib/pin-rate-limit";
import { resolveTenant } from "../src/lib/tenant";
import { MAX_STORED_SANDBOX_RFQS, MAX_UPLOAD_BYTES } from "../src/lib/upload-limits";
import { actorFromIdentity, LOCAL_DEV_DISPLAY_NAME, resolveViewerActor } from "../src/lib/viewer-identity";
import { boundStoredQuotes, getStore } from "../src/lib/store";
import { resetAll, sandboxTenant } from "./helpers";

const TEST_SUPERVISOR_PIN = `pin-${crypto.randomUUID()}`;

function vqTempDirs(): string[] {
  return readdirSync(tmpdir()).filter((name) => name.startsWith("vq-"));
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
    const created = await createRfq(tenant, { golden_rfq_id: "GOLD-WA-01" }, "idem-pin-lock");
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
          const response = toErrorResponse(apiError);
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
    expect(pinAttemptKey(tenant.actor_id, created.rfq.id)).toContain(created.rfq.id);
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
    ).rejects.toBeTruthy();
    const leaked = vqTempDirs().filter((name) => !before.has(name));
    expect(leaked).toEqual([]);
  });

  it("attributes AuditEvent.actor_id to the resolved viewer instead of a hardcoded sandbox rep", async () => {
    const viewer = actorFromIdentity({
      verified: true,
      sub: "user:4242",
      email: "ada@example.com",
      name: "Ada Viewer",
      kind: "person",
      simulated: false,
    });
    const tenant = await resolveTenant(viewer);
    expect(tenant.actor_id).toBe("user:4242");
    expect(tenant.user.full_name).toContain("Ada Viewer");
    expect(tenant.user.id).not.toBe("00000000-0000-4000-8000-000000000101");

    const created = await createRfq(tenant, { pasted_text: "3 pastillas QO de 20" }, "idem-actor");
    const line = created.quote_lines[0]!;
    await patchQuoteLine(tenant, created.rfq.id, line.id, {
      expected_quote_version: created.quote.version,
      confirm_uom: true,
    });

    const events = getAuditTrail(tenant.distributor_id);
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((event) => event.actor_id === "user:4242")).toBe(true);
    expect(events.every((event) => event.payload.actor_id === "user:4242")).toBe(true);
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

  it("bounds stored sandbox quotes after the in-memory cap", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: "3 pastillas QO de 20" }, "idem-bound-seed");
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
    boundStoredQuotes();
    expect(getStore().rfqs.size).toBeLessThanOrEqual(MAX_STORED_SANDBOX_RFQS);
    expect(getStore().rfqs.has(created.rfq.id)).toBe(true);
  });
});
