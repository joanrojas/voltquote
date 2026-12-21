import { describe, expect, it } from "vitest";
import { channelLabel, oldestCopperAgeHours, seriesMountCue } from "../src/components/rfq/workbench-utils";
import type { WorkspaceQuoteLine } from "../src/lib/types";

function line(partial: Partial<WorkspaceQuoteLine>): WorkspaceQuoteLine {
  return {
    is_copper_indexed: false,
    status_override: "ACTIVE",
    copper_age_hours: null,
    sku: null,
    compatibility_notes: null,
    ...partial,
  } as WorkspaceQuoteLine;
}

describe("quote workbench display helpers", () => {
  it("labels inbound channels in Spanish", () => {
    expect(channelLabel("WEB")).toBe("Web");
    expect(channelLabel("EMAIL")).toBe("Correo");
    expect(channelLabel("WHATSAPP")).toBe("WhatsApp");
  });

  it("picks the oldest server-computed copper age without recomputing TTL math", () => {
    expect(
      oldestCopperAgeHours([
        line({ is_copper_indexed: true, copper_age_hours: 12 }),
        line({ is_copper_indexed: true, copper_age_hours: 40 }),
        line({ is_copper_indexed: false, copper_age_hours: 90 }),
        line({ is_copper_indexed: true, copper_age_hours: 8, status_override: "DISCARDED" }),
      ]),
    ).toBe(40);
  });

  it("joins brand, series, and mount cues from the matched SKU", () => {
    expect(
      seriesMountCue(
        line({
          sku: {
            erp_sku_id: "sku-1",
            erp_code: "QO120",
            manufacturer_part_number: "QO120",
            raw_description: "Pastilla QO 20A",
            canonical_brand: "Square D",
            brand_raw: "Square D",
            selling_uom: "PZA",
            is_copper_indexed: false,
            category: "breaker",
            busbar_family: "QO",
            mount: "plug-on",
          },
        }),
      ),
    ).toBe("Square D · QO · plug-on");
  });
});
