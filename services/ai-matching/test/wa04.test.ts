import { describe, expect, it } from "vitest";
import { extractHandwrittenPhotoLines, extractVoiceTranscriptLines, extractWhatsAppLines } from "../src/extract.js";
import { parseMexicanElectricalQuery } from "../src/slang.js";
import {
  prepareElectricalQuery,
  replaceSpokenNumbers,
  stripPriceAnnotations,
} from "../src/preprocess.js";
import {
  assertChannelGates,
  assertEvalGates,
  extractedQuantityError,
  substituteDisclaimerMissing,
  type EvalScorecard,
} from "../src/eval.js";
import { enrichSku } from "../src/enrich.js";
import { HybridSkuMatcher } from "../src/match.js";
import type { BrandEquivalent, CanonicalSkuRecord } from "@voltquote/schema";

function passingCard(overrides: Partial<EvalScorecard> = {}): EvalScorecard {
  return {
    rfq_count: 59,
    line_count: 120,
    line_recall: 1,
    top1_accuracy: 0.99,
    top3_accuracy: 1,
    valid_equivalent_rate: 1,
    unsafe_mount_swaps: 0,
    uom_error_rate: 0,
    pricing_uom_error_rate: 0,
    traffic_light_precision: { GREEN: 1, YELLOW: 1, RED: 1 },
    traffic_light_overall_precision: 1,
    unmatched_lines: 0,
    top1_hits: 120,
    top3_hits: 120,
    scored_match_lines: 120,
    unique_expected_skus: 80,
    wrong_sku_green: 0,
    cross_series_swaps: 0,
    categories_covered: [
      "breaker",
      "cable",
      "conduit",
      "contactor",
      "enclosure",
      "fuse",
      "lighting",
      "load_center",
      "wiring_device",
    ],
    latency_p50_ms: 10,
    latency_p95_ms: 20,
    latency_whatsapp_10_p95_ms: 30,
    latency_excel_100_p95_ms: 40,
    misses: [],
    nom_disclaimer_failures: 0,
    price_text_leaks: 0,
    channel: "typed",
    ...overrides,
  };
}

describe("WA-04 noisy es-MX voice and handwritten OCR hardening", () => {
  it("converts spoken Mexican quantities, gauges, and pack lengths", () => {
    expect(replaceSpokenNumbers("dos rollos de cien metros")).toMatch(/2 rollos de 100 metros/);
    expect(replaceSpokenNumbers("un carrete de mil metros")).toMatch(/1 carrete de 1000 metros/);
    expect(replaceSpokenNumbers("cincuenta metros")).toMatch(/50 metros/);
    expect(replaceSpokenNumbers("veinte metros del doce rojo")).toMatch(/20 metros del 12 rojo/);
    expect(prepareElectricalQuery("tres pastillas de veinte amperes")).toMatch(/3 pastillas de 20 amperes/i);
    const loadCenter = parseMexicanElectricalQuery("un centro de carga QOD seis empotrar");
    expect(loadCenter.qty).toBe(1);
    expect(loadCenter.uom).toBe("PZA");
    expect(parseMexicanElectricalQuery("un gabinete metalico NEMA 1 303020").qty).toBe(1);
    expect(parseMexicanElectricalQuery("una luminaria LED T8 18W").qty).toBe(1);
    expect(parseMexicanElectricalQuery("un contactor TeSys D 18A bobina 220V").qty).toBe(1);
  });

  it("normalizes ASR slips and keeps PR #21 del-gauge guards", () => {
    const condumex = parseMexicanElectricalQuery("cincuenta metros de cable del doce negro THW condu mex");
    expect(condumex.brand).toBe("CONDUMEX");
    expect(condumex.specs.gauge_awg).toBe("12");
    expect(condumex.qty).toBe(50);
    expect(condumex.uom).toBe("M");
    expect(condumex.wants_cut_meter).toBe(true);

    const qo = parseMexicanElectricalQuery("tres pastillas cuo veinte Square D");
    expect(qo.specs.series).toBe("QO");
    expect(qo.specs.amps).toBe(20);
    expect(qo.qty).toBe(3);

    const rolls = parseMexicanElectricalQuery("dos rollos de cien metros de cable del doce rojo Viakon");
    expect(rolls.qty).toBe(2);
    expect(rolls.uom).toBe("RLL100");
    expect(rolls.wants_cut_meter).toBe(false);

    const carrete = parseMexicanElectricalQuery("un carrete de mil metros de cable cuatro negro THW Condumex");
    expect(carrete.qty).toBe(1);
    expect(carrete.uom).toBe("CAR1000");
    expect(carrete.wants_cut_meter).toBe(false);

    for (const raw of ["poliducto del 2", "poliducto del dos naranja"]) {
      const parsed = parseMexicanElectricalQuery(raw);
      expect(parsed.category, raw).toBe("conduit");
      expect(parsed.specs.gauge_awg, raw).toBeUndefined();
    }
    const breaker = parseMexicanElectricalQuery("pastilla QO del 20");
    expect(breaker.category).toBe("breaker");
    expect(breaker.specs.gauge_awg).toBeUndefined();
    const fuse = parseMexicanElectricalQuery("fusible del 60");
    expect(fuse.category).toBe("fuse");
    expect(fuse.specs.gauge_awg).toBeUndefined();
  });

  it("repairs OCR Q0120 / 1/O, abbreviated UoMs, and strips scribbled prices", () => {
    expect(prepareElectricalQuery("8 pzas Q0120 SQD")).toMatch(/QO120/);
    expect(prepareElectricalQuery("cable 1/O negro")).toMatch(/1\/0/);
    expect(stripPriceAnnotations("2 rllos cable 12 negro THW Condumex ~ $180")).not.toMatch(/\$180|~/);
    expect(stripPriceAnnotations("6 pastillas QO 1P 15A (aprox $1,500 mxn)")).not.toMatch(/aprox|1,500|mxn|\$/);
    expect(stripPriceAnnotations("ocupo como 50 metros de cable del 12 negro THW Condumex")).toMatch(/50 metros/);
    expect(stripPriceAnnotations("mándame aprox 100 metros de poliducto naranja 1/2")).toMatch(/100 metros/);
    expect(stripPriceAnnotations("alrededor de 20 pastillas QO 1P 20A Square D")).toMatch(/20 pastillas/);
    expect(stripPriceAnnotations("aprox 1500 pesos")).not.toMatch(/1500|pesos/);
    expect(stripPriceAnnotations("contacto $45 c/u")).not.toMatch(/\$45|c\/u/);
    expect(parseMexicanElectricalQuery("ocupo como 50 metros de cable del 12").qty).toBe(50);
    expect(parseMexicanElectricalQuery("mándame aprox 100 metros de poliducto naranja 1/2").qty).toBe(100);
    expect(parseMexicanElectricalQuery("alrededor de 20 pastillas QO 1P 20A").qty).toBe(20);

    const photo = extractHandwrittenPhotoLines(
      [
        "Obra Nave Industrial Apodaca - Ing. Morales - 21/dic",
        "3 rll 100m cable 12 rojo THW Viakon ~ $180",
        "15 pzs pastilla Q0120 SQD",
        "1 car 1000m cable 1/O negro THW Condumex",
      ].join("\n"),
    );
    expect(photo).toHaveLength(3);
    expect(photo[0]?.parsed_qty).toBe(3);
    expect(photo[0]?.parsed_uom).toBe("RLL100");
    expect(photo[0]?.raw_text).not.toMatch(/\$180/);
    expect(photo[1]?.parsed_mpn).toMatch(/QO120/);
    expect(photo[2]?.parsed_uom).toBe("CAR1000");
    expect(parseMexicanElectricalQuery(photo[2]!.raw_text).specs.gauge_awg).toBe("1/0");
  });

  it("segments noisy voice transcripts and drops conversational fillers", () => {
    const lines = extractVoiceTranscriptLines(
      [
        "oye qué onda fíjate que me urge cotizar",
        "tres pastillas QO de veinte amperes",
        "también échame dos rollos de cien metros de cable del doce rojo Viakon porfa",
      ].join("\n"),
    );
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.every((line) => !/^(oye|qué onda|fíjate)/i.test(line.raw_text))).toBe(true);
    expect(lines[0]?.parsed_qty).toBe(3);
    expect(lines[1]?.parsed_uom).toBe("RLL100");
    expect(lines[1]?.parsed_qty).toBe(2);
  });

  it("does not treat conduit fractions like 3/4 as handwritten date headers", () => {
    const lines = extractWhatsAppLines(
      ["20 tramos tubo conduit pared delgada 3/4", "15 codos pared delgada 3/4", "30m poliducto naranja 1/2"].join("\n"),
    );
    expect(lines.map((line) => line.raw_text)).toEqual([
      "20 tramos tubo conduit pared delgada 3/4",
      "15 codos pared delgada 3/4",
      "30m poliducto naranja 1/2",
    ]);
  });

  it("fails the eval gate when recall, Top-1, UoM, or unsafe-mount regress", () => {
    expect(assertChannelGates(passingCard(), "typed")).toEqual([]);

    expect(assertChannelGates(passingCard({ line_recall: 0.9 }), "typed").join("\n")).toMatch(/line recall/);
    expect(assertChannelGates(passingCard({ top1_accuracy: 0.5 }), "typed").join("\n")).toMatch(/Top-1/);
    expect(assertChannelGates(passingCard({ uom_error_rate: 0.01 }), "typed").join("\n")).toMatch(/UoM/);
    expect(assertChannelGates(passingCard({ unsafe_mount_swaps: 0.01 }), "typed").join("\n")).toMatch(/unsafe mount/);
    expect(assertChannelGates(passingCard({ wrong_sku_green: 1 }), "typed").join("\n")).toMatch(/wrong-SKU GREEN/);
    expect(assertChannelGates(passingCard({ cross_series_swaps: 0.01 }), "typed").join("\n")).toMatch(/cross-series/);
    expect(assertChannelGates(passingCard({ pricing_uom_error_rate: 0.02 }), "typed").join("\n")).toMatch(/pricing/);
    expect(assertChannelGates(passingCard({ nom_disclaimer_failures: 1 }), "typed").join("\n")).toMatch(/NOM-001-SEDE/);
    expect(assertChannelGates(passingCard({ price_text_leaks: 2 }), "typed").join("\n")).toMatch(/price text/);

    const combined = passingCard({
      channel: "combined",
      channels: {
        typed: passingCard({ channel: "typed" }),
        voice_transcript: passingCard({ channel: "voice_transcript", rfq_count: 8, line_recall: 0.8 }),
        handwritten_photo: passingCard({ channel: "handwritten_photo", rfq_count: 8 }),
      },
    });
    expect(assertEvalGates(combined).some((failure) => failure.includes("voice_transcript") && failure.includes("line recall"))).toBe(
      true,
    );

    const shortWa04 = passingCard({
      channel: "combined",
      channels: {
        typed: passingCard({ channel: "typed" }),
        voice_transcript: passingCard({ channel: "voice_transcript", rfq_count: 4, line_count: 10 }),
        handwritten_photo: passingCard({ channel: "handwritten_photo", rfq_count: 4, line_count: 10 }),
      },
    });
    expect(assertEvalGates(shortWa04).some((failure) => /WA-04 Golden RFQs/.test(failure))).toBe(true);
    expect(assertEvalGates(shortWa04).some((failure) => /WA-04 gold lines/.test(failure))).toBe(true);
  });

  it("treats missing extracted qty/UoM as a real eval error", () => {
    expect(extractedQuantityError(null, { requested_qty: 2, requested_uom: "RLL100" })).toBe(true);
    expect(extractedQuantityError({ parsed_qty: null, parsed_uom: "RLL100" }, { requested_qty: 2, requested_uom: "RLL100" })).toBe(
      true,
    );
    expect(extractedQuantityError({ parsed_qty: 2, parsed_uom: null }, { requested_qty: 2, requested_uom: "RLL100" })).toBe(true);
    expect(extractedQuantityError({ parsed_qty: 2, parsed_uom: "RLL100" }, { requested_qty: 2, requested_uom: "RLL100" })).toBe(
      false,
    );
  });

  it("requires the runtime substitute disclaimer on equivalent matcher output", () => {
    const viakon: CanonicalSkuRecord = {
      erp_sku_id: "VKN-THW12-RJ-RLL100",
      erp_code: "VKN-THW12-RJ-RLL100",
      manufacturer_part_number: "VKN-THW12-RJ-RLL100",
      raw_description: "CAB CU THW-2-LS CAL 12 RJ R/100M VIAKON 600V",
      brand_raw: "VIAKON",
      category_raw: "CABLES Y CONDUCTORES",
      selling_uom: "RLL100",
      base_uom: "M",
      pack_conversion_factor: 100,
      is_copper_indexed: true,
      is_active: true,
      sat_clave_prod_serv: "26121636",
      updated_at: "2026-12-20T08:00:00-06:00",
    };
    const condumex: CanonicalSkuRecord = {
      ...viakon,
      erp_sku_id: "CDMX-THW12-RJ-RLL100",
      erp_code: "CDMX-THW12-RJ-RLL100",
      manufacturer_part_number: "CDMX-THW12-RJ-RLL100",
      raw_description: "CAB CU THW-LS CAL 12 RJ R/100M CONDUMEX 600V",
      brand_raw: "CONDUMEX",
    };
    const equivalents: BrandEquivalent[] = [
      {
        id: "EQ-CABLE",
        distributor_id: null,
        source_brand: "Viakon",
        source_mpn: "VKN-THW12-RJ-RLL100",
        target_brand: "Condumex",
        target_mpn: "CDMX-THW12-RJ-RLL100",
        equivalence_type: "CABLE_NORM_PARITY",
        compatibility_notes: "Paridad NOM-063-SCFI",
        is_verified: true,
        mount_compatible: true,
        source_busbar_family: null,
        target_busbar_family: null,
      },
    ];
    const matcher = new HybridSkuMatcher(
      [enrichSku(viakon), enrichSku(condumex)],
      equivalents,
      [
        {
          erp_sku_id: viakon.erp_sku_id,
          branch_code: "CEDIS_MTY",
          branch_name: "CEDIS Monterrey",
          qty_on_hand: 0,
          qty_committed: 0,
          qty_available: 0,
          snapshot_at: "2026-12-20T08:00:00-06:00",
        },
        {
          erp_sku_id: condumex.erp_sku_id,
          branch_code: "CEDIS_MTY",
          branch_name: "CEDIS Monterrey",
          qty_on_hand: 40,
          qty_committed: 0,
          qty_available: 40,
          snapshot_at: "2026-12-20T08:00:00-06:00",
        },
      ],
    );
    const hit = matcher.match("2 rollos cable 12 rojo THW Viakon");
    if (hit.match_type === "EQUIVALENT") {
      expect(hit.substitute_disclaimer).toMatch(/NOM-001-SEDE/);
      expect(hit.substitute_disclaimer).toMatch(/no garantiza NOM-001-SEDE/i);
      expect(substituteDisclaimerMissing(hit)).toBe(false);
    }
    expect(
      substituteDisclaimerMissing({
        match_type: "EQUIVALENT",
        extra_flags: ["EQUIVALENT_SUGGESTED"],
        substitute_disclaimer: null,
      }),
    ).toBe(true);
  });
});
