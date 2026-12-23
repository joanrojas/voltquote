import { describe, expect, it } from "vitest";
import { generateCatalog, Rng, SANDBOX_SEED } from "@voltquote/sandbox";
import {
  assertCounterGates,
  COUNTER_BASELINE,
  scoreCounterMessages,
  type CounterScorecard,
  type ReadLine,
} from "../src/counter-eval.js";
import { HELD_COUNTER_MESSAGES } from "../src/counter-messages-held.js";
import { COUNTER_MESSAGES } from "../src/counter-messages.js";
import { counterText, line, msg } from "../src/counter-suite.js";
import { alignExtractedLines } from "../src/eval.js";

const ALL = [...COUNTER_MESSAGES, ...HELD_COUNTER_MESSAGES];

describe("counter language messages", () => {
  it("opens with the product owner's example, word for word", () => {
    const first = COUNTER_MESSAGES[0]!;
    expect(counterText(first)).toBe(
      [
        "Buen día inge 🙌 me urge pa mañana:",
        "– 10 rollos cable THW cal 12 negro (condumex o kobrex)",
        "– 5 cajas chalupa reforzada",
        "– 20 contactos dúplex marfil",
        "– 6 tubos conduit p/delgada 3/4 con coples",
        "– 2 pinzas d electricista klein",
        "– 1 caja tornillos autorroscantes 8x1",
        "si no hay cal 12 mándame cal 10 y me pasas precio porfa 🙏",
      ].join("\n"),
    );
    expect(first.lines.map((want) => want.ask)).toEqual([[], ["unidad"], ["grado"], [], ["cantidad"], [], ["unidad"]]);
    expect(first.lines[0]!.alt).toBe("cal 10");
    expect(first.notes).toContain("urgente para mañana");
  });

  it("has at least 150 different messages and holds back a third", () => {
    expect(ALL.length).toBeGreaterThanOrEqual(150);
    expect(new Set(ALL.map((message) => message.id)).size).toBe(ALL.length);
    expect(new Set(ALL.map((message) => counterText(message).toLowerCase())).size).toBe(ALL.length);
    expect(HELD_COUNTER_MESSAGES.length / ALL.length).toBeCloseTo(1 / 3, 2);
  });

  it("expects only words that are in the message and products that are in the catalog", () => {
    const descriptions = generateCatalog(new Rng(SANDBOX_SEED)).skus.map((sku) => sku.raw_description);
    for (const message of ALL) {
      for (const want of message.lines) {
        expect(counterText(message), message.id).toContain(want.said);
        if (want.sku) expect(descriptions.some((d) => want.sku!.test(d)), `${message.id} ${want.sku}`).toBe(true);
        expect(want.qty === null, `${message.id} "${want.said}" asks for a missing quantity`).toBe(
          want.ask.includes("cantidad"),
        );
      }
    }
  });

  it("holds no phone, email, tax id or link", () => {
    for (const message of ALL) {
      const text = [counterText(message), ...message.notes].join("\n");
      expect(text, message.id).not.toMatch(/\S@\S/);
      expect(text, message.id).not.toMatch(/(?:\d[\s().-]*){8,}/);
      expect(text, message.id).not.toMatch(/\b[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}\b/i);
      expect(text, message.id).not.toMatch(/https?:|www\./i);
    }
  });
});

describe("counter language score", () => {
  const read = (rows: Array<Partial<ReadLine> & { raw_text: string }>) => (): ReadLine[] =>
    rows.map((row) => ({ qty: 1, uom: "PZA", description: null, light: "RED", ...row }));
  const score = (message: Parameters<typeof scoreCounterMessages>[0][number], rows: Parameters<typeof read>[0]) =>
    scoreCounterMessages([message], read(rows), alignExtractedLines);

  const clear = msg("t1", "1 martillo rojo", [line("1 martillo rojo", /MARTILLO ROJO/, 1, "PZA")]);
  const vague = msg("t2", "1 martillo", [line("1 martillo", /MARTILLO/, 1, "PZA", ["color"])]);
  const notCarried = msg("t3", "1 yunque", [line("1 yunque", null, 1, "PZA")]);

  it("counts a right line, and says when it was held for nothing", () => {
    const green = score(clear, [{ raw_text: "1 martillo rojo", description: "MARTILLO ROJO", light: "GREEN" }]);
    expect(green).toMatchObject({ found: 1, needless_doubt: 0, wrong_greens: 0, right_messages: 1, problems: [] });
    const yellow = score(clear, [{ raw_text: "1 martillo rojo", description: "MARTILLO ROJO", light: "YELLOW" }]);
    expect(yellow).toMatchObject({ found: 1, needless_doubt: 1, wrong_greens: 0 });
  });

  it("separates wrong product, wrong quantity, missed and false lines", () => {
    expect(score(clear, [{ raw_text: "1 martillo rojo", description: "MARTILLO AZUL", light: "GREEN" }])).toMatchObject({
      wrong: 1,
      wrong_greens: 1,
    });
    expect(
      score(clear, [{ raw_text: "1 martillo rojo", description: "MARTILLO ROJO", qty: 10, light: "GREEN" }]),
    ).toMatchObject({ wrong: 1, wrong_greens: 1 });
    expect(score(clear, [{ raw_text: "1 martillo rojo" }])).toMatchObject({ missed: 1, wrong: 0 });
    expect(score(clear, [])).toMatchObject({ missed: 1, false_lines: 0 });
    expect(
      score(clear, [
        { raw_text: "1 martillo rojo", description: "MARTILLO ROJO", light: "GREEN" },
        { raw_text: "me urge", description: "PIJA", light: "GREEN" },
      ]),
    ).toMatchObject({ found: 1, false_lines: 1, wrong_greens: 1, right_messages: 0 });
  });

  it("wants a question where the buyer left something out", () => {
    const held = { raw_text: "1 martillo", description: "MARTILLO AZUL" };
    expect(score(vague, [{ ...held, light: "YELLOW" }])).toMatchObject({ correctly_doubtful: 1, wrong_greens: 0 });
    expect(score(vague, [{ ...held, light: "GREEN" }])).toMatchObject({ correctly_doubtful: 0, wrong_greens: 1 });
  });

  it("accepts no product, and only that, for something the catalog does not carry", () => {
    expect(score(notCarried, [{ raw_text: "1 yunque" }])).toMatchObject({ found: 1, needless_doubt: 0 });
    expect(score(notCarried, [{ raw_text: "1 yunque", description: "MARTILLO", light: "YELLOW" }])).toMatchObject({
      wrong: 1,
    });
  });

  it("fails the eval only when a set scores worse than the baseline", () => {
    const card = COUNTER_BASELINE as unknown as CounterScorecard;
    expect(assertCounterGates(card)).toEqual([]);
    const worse = { ...card, held: { ...card.held, found: card.held.found - 1, wrong_greens: card.held.wrong_greens + 1 } };
    expect(assertCounterGates(worse)).toHaveLength(2);
    const better = { ...card, tuned: { ...card.tuned, found: card.tuned.found + 1, false_lines: 0 } };
    expect(assertCounterGates(better)).toEqual([]);
  });
});
