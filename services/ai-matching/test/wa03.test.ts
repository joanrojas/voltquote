import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { priceLine } from "@voltquote/pricing";
import { extractVoiceTranscriptLines } from "../src/extract.js";
import {
  extractRawHandwrittenPhotoLines,
  extractRawVoiceNoteLines,
  isRawExtractedText,
} from "../src/raw-extract.js";
import { parseMexicanElectricalQuery } from "../src/slang.js";
import type { CanonicalCustomerRecord, CanonicalPriceRecord, CanonicalSkuRecord, CanonicalStockRecord } from "@voltquote/schema";

const fixtures = resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/wa03");

interface Fixture {
  id: string;
  transcript?: string;
  ocr?: string;
  lines: Array<{ qty: string; uom: string; description: string }>;
}

function load(name: string): Fixture[] {
  return JSON.parse(readFileSync(resolve(fixtures, name), "utf8")) as Fixture[];
}

function assertRawLines(
  extracted: ReturnType<typeof extractRawVoiceNoteLines>,
  expected: Fixture["lines"],
) {
  expect(extracted).toHaveLength(expected.length);
  extracted.forEach((line, idx) => {
    expect(isRawExtractedText(line)).toBe(true);
    expect(line).toMatchObject(expected[idx]!);
    expect(JSON.stringify(line)).not.toMatch(/price|precio|iva|fx|stock|eligib|converted/i);
    expect(line.raw_text).not.toMatch(/\$|iva|mxn|usd/i);
  });
}

describe("WA-03 raw es-MX voice and handwritten extractors", () => {
  it("emits written qty, uom and description text from voice-note STT fixtures", () => {
    for (const fixture of load("voice-notes.json")) {
      assertRawLines(extractRawVoiceNoteLines(fixture.transcript!), fixture.lines);
    }
  });

  it("emits written qty, uom and description text from handwritten photo fixtures", () => {
    for (const fixture of load("handwritten-photos.json")) {
      assertRawLines(extractRawHandwrittenPhotoLines(fixture.ocr!), fixture.lines);
    }
  });

  it("does not throw on ordinary buyer phrases that mention IVA or stock", () => {
    expect(() => extractRawVoiceNoteLines("3 pastillas QO de 20 con IVA")).not.toThrow();
    expect(() => extractRawVoiceNoteLines("si tienes existencia de 10 QO120")).not.toThrow();
    const [iva] = extractRawVoiceNoteLines("3 pastillas QO de 20 con IVA");
    expect(iva?.raw_text).not.toMatch(/\biva\b/i);
  });

  it("prices extracted voice qty through packages/pricing without LLM math", () => {
    const [line] = extractVoiceTranscriptLines("3 pastillas QO de 20");
    const parsed = parseMexicanElectricalQuery(line!.raw_text);
    expect(parsed.qty).toBe(3);
    expect(parsed.uom).toBe("PZA");

    const sku: CanonicalSkuRecord = {
      erp_sku_id: "QO120",
      erp_code: "QO120",
      manufacturer_part_number: "QO120",
      raw_description: "PASTILLA QO 1P 20A",
      brand_raw: "SQUARE D",
      category_raw: "INTERRUPTORES",
      selling_uom: "PZA",
      base_uom: "PZA",
      pack_conversion_factor: 1,
      is_copper_indexed: false,
      is_active: true,
      sat_clave_prod_serv: "39121000",
      updated_at: "2026-12-20T08:00:00-06:00",
    };
    const price: CanonicalPriceRecord = {
      erp_sku_id: "QO120",
      price_list_code: "LISTA_BASE",
      currency: "MXN",
      list_price: 100,
      unit_cost: 60,
      min_margin_pct: 12,
      price_updated_at: "2026-12-20T08:00:00-06:00",
    };
    const customer: CanonicalCustomerRecord = {
      erp_customer_id: "CLI-0482",
      rfc: "TEI180512AB9",
      legal_name: "Cliente Demo",
      segment: "TABLERISTA",
      price_list_code: "LISTA_BASE",
      default_discount_pct: 0,
      brand_discounts: {},
      credit_status: "ACTIVE",
      payment_terms_days: 30,
    };
    const stock: CanonicalStockRecord[] = [
      {
        erp_sku_id: "QO120",
        branch_code: "CEDIS_MTY",
        branch_name: "CEDIS Monterrey",
        qty_on_hand: 20,
        qty_committed: 0,
        qty_available: 20,
        snapshot_at: "2026-12-20T08:00:00-06:00",
      },
    ];
    const priced = priceLine(
      {
        sku,
        price,
        customer,
        stock,
        requested_qty: parsed.qty!,
        requested_uom: parsed.uom!,
      },
      { fx_usd_mxn: 17.5, now: new Date("2026-12-20T12:00:00-06:00") },
    );
    expect(priced.requested_qty).toBe(3);
    expect(priced.quoted_qty).toBe(3);
    expect(priced.line_subtotal).toBeGreaterThan(0);
  });
});
