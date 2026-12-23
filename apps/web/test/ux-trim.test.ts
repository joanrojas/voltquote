import { beforeEach, describe, expect, it } from "vitest";
import { parseAnalyticsQuery } from "../src/lib/analytics-schemas";
import { approveQuote, createRfq, getWorkspace } from "../src/lib/quote-service";
import { getStore } from "../src/lib/store";
import { resetAll, sandboxTenant } from "./helpers";

beforeEach(() => resetAll());

describe("approving accepts the green lines", () => {
  it("marks them and names them in the approval record", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "3 pastillas QO 1P 20A", customer_erp_id: "CLI-0482" },
      "trim-green",
    );
    const [line] = created.quote_lines;
    expect(line).toMatchObject({ traffic_light: "GREEN", green_confirmed_by_user_id: null });

    const approved = await approveQuote(tenant, created.rfq.id, created.quote.version, "trim-green-approve");
    expect(approved.quote_lines[0]!.green_confirmed_by_user_id).toBe(tenant.user.id);
    const record = getStore(tenant.distributor_id).audit.find((event) => event.action === "APPROVE_QUOTE");
    expect(record?.payload).toMatchObject({ accepted_green_line_ids: [line!.id] });
  });

  it("accepts nothing while a gate still blocks the quote", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "3 pastillas QO 1P 20A\n500 pastillas QO 1P 20A", customer_erp_id: "CLI-0482" },
      "trim-blocked",
    );
    await expect(
      approveQuote(tenant, created.rfq.id, created.quote.version, "trim-blocked-approve"),
    ).rejects.toMatchObject({ code: "APPROVAL_GATE_BLOCKED" });
    const after = await getWorkspace(tenant, created.rfq.id);
    expect(after.quote.status).toBe("DRAFT");
    expect(after.quote_lines.map((line) => line.green_confirmed_by_user_id)).toEqual([null, null]);
  });
});

describe("dashboard dates", () => {
  it("reads dd/mm/aaaa day first, and still accepts the dates in saved links", () => {
    const expected = { from: "2026-12-01", to: "2026-12-05" };
    expect(parseAnalyticsQuery(new URLSearchParams("from=1/12/2026&to=05/12/2026"))).toEqual(expected);
    expect(parseAnalyticsQuery(new URLSearchParams("from=2026-12-01&to=2026-12-05"))).toEqual(expected);
  });
});
