import { describe, expect, it } from "vitest";
import type { Distributor, Quote } from "@voltquote/schema";
import { QUOTE_LINE_FLAGS, SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { evaluateApprovalGates, gatesAreClear } from "../src/lib/approval-gates";
import { effectiveTrafficLight, flagReason, lineAttentionReasons } from "../src/lib/exception-review";
import type { AppUser, WorkspaceQuoteLine } from "../src/lib/types";

const distributor: Distributor = {
  id: SANDBOX_DISTRIBUTOR_ID,
  slug: "demo",
  legal_name: "Demo",
  rfc: "DEN010101DN1",
  erp_type: "SANDBOX",
  fx_usd_mxn: 20.45,
  copper_ttl_hours: 48,
  whatsapp_phone_id: null,
  inbound_email: null,
  created_at: "2026-01-01T00:00:00Z",
};

const user: AppUser = {
  id: "rep",
  distributor_id: SANDBOX_DISTRIBUTOR_ID,
  email: "rep@demo",
  full_name: "Rep",
  role: "REP",
  max_discount_override_pct: 3,
};

function quote(overrides: Partial<Quote> = {}): Quote {
  return {
    id: "q1",
    distributor_id: SANDBOX_DISTRIBUTOR_ID,
    rfq_id: "r1",
    folio: "COT-2026-0001",
    version: 1,
    currency: "MXN",
    fx_rate_applied: 20.45,
    subtotal: 100,
    iva_amount: 16,
    grand_total: 116,
    overall_margin_pct: 20,
    valid_until: "2026-12-27",
    status: "DRAFT",
    approved_by_user_id: null,
    approved_at: null,
    pdf_url: null,
    erp_export_url: null,
    loss_reason: null,
    ...overrides,
  };
}

function line(overrides: Partial<WorkspaceQuoteLine> = {}): WorkspaceQuoteLine {
  return {
    id: "l1",
    quote_id: "q1",
    rfq_line_id: "rl1",
    matched_sku_id: "QO120",
    match_type: "EXACT",
    traffic_light: "GREEN",
    flags: [],
    quoted_qty: 1,
    quoted_uom: "PZA",
    conversion_formula: null,
    unit_list_price: 10,
    discount_pct: 0,
    unit_net_price: 10,
    unit_cost: 7,
    line_total: 10,
    line_margin_pct: 30,
    match_confidence: 0.95,
    candidate_alternatives: [],
    line_number: 1,
    raw_text: "pastilla",
    requested_qty: 1,
    requested_uom: "PZA",
    status_override: "ACTIVE",
    uom_confirmed_by_user_id: null,
    equivalent_confirmed_by_user_id: null,
    copper_price_confirmed_at: null,
    copper_confirm_note: null,
    margin_override_reason: null,
    margin_override_note: null,
    margin_approved_by_user_id: null,
    green_confirmed_by_user_id: null,
    ai_original_sku_id: "QO120",
    min_margin_pct: 12,
    copper_age_hours: null,
    is_copper_indexed: false,
    stock_by_branch: [],
    qty_available_total: 10,
    sku: null,
    equivalence_type: null,
    mount_compatible: null,
    compatibility_notes: null,
    nom_disclaimer_required: false,
    lock_reason: null,
    line_subtotal: 10,
    mount_warning: null,
    discount_ceiling_pct: 10,
    allowed_uoms: ["PZA"],
    ...overrides,
  };
}

describe("line review gate", () => {
  const confirmation = (flags: WorkspaceQuoteLine["flags"], quantity = 1, sku = "QO120") => ({
    user_id: "rep",
    confirmed_at: "2026-12-20T12:00:00Z",
    sku_code: sku,
    quantity,
    uom: "PZA",
    flags,
  });
  const gate = (item: WorkspaceQuoteLine) =>
    evaluateApprovalGates(quote(), [item], distributor, user).find((g) => g.code === "UNCONFIRMED_LINE_REVIEW");

  it.each(["AMBIGUOUS_MATCH", "MISSING_SPEC", "POLES_UNCONFIRMED", "LOW_STOCK"] as const)(
    "blocks %s until the line is confirmed for the same SKU and quantity",
    (flag) => {
      const pending = line({ flags: [flag] });
      expect(gate(pending)).toMatchObject({ blocked: true, line_ids: ["l1"] });
      expect(effectiveTrafficLight(pending)).toBe("YELLOW");
      expect(lineAttentionReasons(pending)).toEqual([{ code: flag, ...flagReason(flag) }]);

      const confirmed = line({ flags: [flag], review_confirmation: confirmation([flag]) });
      expect(gate(confirmed)?.blocked).toBe(false);
      expect(effectiveTrafficLight(confirmed)).toBe("GREEN");
      expect(gate(line({ flags: [flag], review_confirmation: confirmation([flag], 2) }))?.blocked).toBe(true);
      expect(gate(line({ flags: [flag], review_confirmation: confirmation([flag], 1, "QO130") }))?.blocked).toBe(true);
    },
  );

  it("asks again when a new doubt appears after the confirmation", () => {
    const item = line({
      flags: ["POLES_UNCONFIRMED", "LOW_STOCK"],
      review_confirmation: confirmation(["POLES_UNCONFIRMED"]),
    });
    expect(gate(item)?.blocked).toBe(true);
    expect(lineAttentionReasons(item).map((reason) => reason.code)).toEqual(["LOW_STOCK"]);
  });

  it("explains every flag in Spanish with an action", () => {
    for (const flag of QUOTE_LINE_FLAGS) {
      expect(flagReason(flag).reason, flag).toBeTruthy();
      expect(flagReason(flag).action, flag).toBeTruthy();
    }
    expect(lineAttentionReasons(line({ match_type: "UNMATCHED", matched_sku_id: null }))[0]?.code).toBe("UNMATCHED");
    expect(lineAttentionReasons(line({ match_type: "MANUAL", nom_disclaimer_required: true }))[0]?.code).toBe(
      "EQUIVALENT_SUGGESTED",
    );
    expect(lineAttentionReasons(line({ flags: ["USD_FX_APPLIED"] }))).toEqual([]);
  });
});

describe("evaluateApprovalGates", () => {
  it("clears a fully confirmed green quote", () => {
    const gates = evaluateApprovalGates(quote(), [line()], distributor, user);
    expect(gatesAreClear(gates)).toBe(true);
  });

  it("blocks unresolved red lines", () => {
    const gates = evaluateApprovalGates(
      quote(),
      [line({ traffic_light: "RED", match_type: "UNMATCHED", matched_sku_id: null })],
      distributor,
      user,
    );
    expect(gates.find((g) => g.code === "UNRESOLVED_RED_LINES")?.blocked).toBe(true);
  });

  it("unblocks red lines marked POR_COTIZAR", () => {
    const gates = evaluateApprovalGates(
      quote(),
      [line({ traffic_light: "RED", match_type: "UNMATCHED", status_override: "POR_COTIZAR" })],
      distributor,
      user,
    );
    expect(gates.find((g) => g.code === "UNRESOLVED_RED_LINES")?.blocked).toBe(false);
    expect(gates.find((g) => g.code === "NO_PRICED_LINES")?.blocked).toBe(true);
  });

  it("blocks approval when every line is pending or discarded", () => {
    const gates = evaluateApprovalGates(
      quote(),
      [
        line({ status_override: "POR_COTIZAR" }),
        line({ id: "l2", status_override: "DISCARDED" }),
      ],
      distributor,
      user,
    );
    expect(gates.find((g) => g.code === "NO_PRICED_LINES")?.blocked).toBe(true);
    expect(gatesAreClear(gates)).toBe(false);
  });

  it("blocks unacknowledged UoM conversion", () => {
    const gates = evaluateApprovalGates(
      quote(),
      [line({ traffic_light: "YELLOW", flags: ["UOM_CONVERTED"] })],
      distributor,
      user,
    );
    expect(gates.find((g) => g.code === "UNACKNOWLEDGED_UOM")?.blocked).toBe(true);
  });

  it("blocks unconfirmed equivalents", () => {
    const gates = evaluateApprovalGates(
      quote(),
      [line({ traffic_light: "YELLOW", match_type: "EQUIVALENT", flags: ["EQUIVALENT_SUGGESTED"] })],
      distributor,
      user,
    );
    expect(gates.find((g) => g.code === "UNCONFIRMED_EQUIVALENT")?.blocked).toBe(true);
  });

  it("blocks cross-brand MANUAL swaps until the NOM-001-SEDE disclaimer is confirmed", () => {
    const blocked = evaluateApprovalGates(
      quote(),
      [
        line({
          traffic_light: "YELLOW",
          match_type: "MANUAL",
          nom_disclaimer_required: true,
        }),
      ],
      distributor,
      user,
    );
    expect(blocked.find((g) => g.code === "UNCONFIRMED_EQUIVALENT")?.blocked).toBe(true);

    const cleared = evaluateApprovalGates(
      quote(),
      [
        line({
          traffic_light: "GREEN",
          match_type: "MANUAL",
          nom_disclaimer_required: true,
          equivalent_confirmed_by_user_id: "rep",
        }),
      ],
      distributor,
      user,
    );
    expect(cleared.find((g) => g.code === "UNCONFIRMED_EQUIVALENT")?.blocked).toBe(false);
  });

  it("blocks stale copper without confirmation", () => {
    const gates = evaluateApprovalGates(
      quote(),
      [
        line({
          traffic_light: "YELLOW",
          flags: ["STALE_COPPER"],
          is_copper_indexed: true,
        }),
      ],
      distributor,
      user,
    );
    expect(gates.find((g) => g.code === "EXPIRED_COPPER_TTL")?.blocked).toBe(true);
  });

  it("blocks below-margin lines until supervisor override", () => {
    const blocked = evaluateApprovalGates(
      quote(),
      [line({ traffic_light: "RED", flags: ["BELOW_MARGIN_FLOOR"] })],
      distributor,
      user,
    );
    expect(blocked.find((g) => g.code === "BELOW_MARGIN_FLOOR")?.blocked).toBe(true);

    const cleared = evaluateApprovalGates(
      quote(),
      [
        line({
          traffic_light: "RED",
          flags: ["BELOW_MARGIN_FLOOR"],
          margin_override_reason: "COMPETITOR_MATCH",
          margin_approved_by_user_id: "sup",
          approval_snapshot: {
            sku_code: "QO120",
            quantity: 1,
            uom: "PZA",
            discount_pct: 0,
            margin_pct: 30,
          },
        }),
      ],
      distributor,
      user,
    );
    expect(cleared.find((g) => g.code === "BELOW_MARGIN_FLOOR")?.blocked).toBe(false);
    expect(cleared.find((g) => g.code === "UNRESOLVED_RED_LINES")?.blocked).toBe(false);
  });

  it("rejects a supervisor override whose approval snapshot no longer matches the line", () => {
    const gates = evaluateApprovalGates(
      quote(),
      [
        line({
          traffic_light: "RED",
          flags: ["BELOW_MARGIN_FLOOR"],
          margin_override_reason: "COMPETITOR_MATCH",
          margin_approved_by_user_id: "sup",
          line_margin_pct: 8,
          approval_snapshot: {
            sku_code: "QO120",
            quantity: 1,
            uom: "PZA",
            discount_pct: 0,
            margin_pct: 30,
          },
        }),
      ],
      distributor,
      user,
    );
    expect(gates.find((g) => g.code === "BELOW_MARGIN_FLOOR")?.blocked).toBe(true);
    expect(gates.find((g) => g.code === "UNRESOLVED_RED_LINES")?.blocked).toBe(true);
  });
});
