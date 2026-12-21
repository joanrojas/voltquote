import { describe, expect, it } from "vitest";
import { extractHandwrittenPhotoLines, extractVoiceTranscriptLines, extractWhatsAppLines } from "../src/extract.js";
import { parseMexicanElectricalQuery } from "../src/slang.js";
import {
  prepareElectricalQuery,
  replaceSpokenNumbers,
  stripPriceAnnotations,
} from "../src/preprocess.js";
import { assertChannelGates, assertEvalGates, type EvalScorecard } from "../src/eval.js";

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
    expect(stripPriceAnnotations("6 pastillas QO 1P 15A aprox 1500")).not.toMatch(/aprox 1500/);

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
  });
});
