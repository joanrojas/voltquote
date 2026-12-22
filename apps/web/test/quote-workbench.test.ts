import { describe, expect, it } from "vitest";
import {
  channelLabel,
  oldestCopperAgeHours,
  seriesMountCue,
  workbenchEnterAction,
} from "../../../src/components/rfq/workbench-utils";
import type { WorkspaceQuoteLine } from "../../../src/lib/types";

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

  it("ignores global Enter on buttons, links, modifiers, and pending patches", () => {
    const yellowUom = line({
      traffic_light: "YELLOW",
      flags: ["UOM_CONVERTED"],
      uom_confirmed_by_user_id: null,
    });
    expect(
      workbenchEnterAction({
        targetTag: "BUTTON",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        patchPending: false,
        line: yellowUom,
      }),
    ).toBe("ignore");
    expect(
      workbenchEnterAction({
        targetTag: "A",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        patchPending: false,
        line: yellowUom,
      }),
    ).toBe("ignore");
    expect(
      workbenchEnterAction({
        targetTag: "DIV",
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        patchPending: false,
        line: yellowUom,
      }),
    ).toBe("ignore");
    expect(
      workbenchEnterAction({
        targetTag: "DIV",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        patchPending: true,
        line: yellowUom,
      }),
    ).toBe("ignore");
  });

  it("never confirms a NOM-001-SEDE disclaimer through global Enter", () => {
    expect(
      workbenchEnterAction({
        targetTag: "DIV",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        patchPending: false,
        line: line({
          traffic_light: "YELLOW",
          flags: ["EQUIVALENT_SUGGESTED"],
          match_type: "EQUIVALENT",
          nom_disclaimer_required: true,
          equivalent_confirmed_by_user_id: null,
        }),
      }),
    ).toBe("none");
  });
});
