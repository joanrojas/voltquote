import { beforeEach, describe, expect, it } from "vitest";
import { createRfq, listRfqs } from "../../../src/lib/quote-service";
import { resetAll, sandboxTenant } from "./helpers";

describe("sandbox inbox seed snapshot", () => {
  beforeEach(() => {
    resetAll();
  });

  it("reseeds the Golden RFQ inbox from the file snapshot in under 3s after resetAll", async () => {
    const tenant = await sandboxTenant();
    const first = await listRfqs(tenant, {});
    expect(first.length).toBeGreaterThanOrEqual(55);

    resetAll();
    const started = Date.now();
    const second = await listRfqs(await sandboxTenant(), {});
    const elapsed = Date.now() - started;
    expect(second.length).toBe(first.length);
    expect(elapsed).toBeLessThan(3_000);

    const created = await createRfq(
      await sandboxTenant(),
      { pasted_text: "3 pastillas QO de 20" },
      "idem-seed-cache",
    );
    expect(created.rfq.id).toBeTruthy();
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
