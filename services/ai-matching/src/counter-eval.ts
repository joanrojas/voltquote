import type { TrafficLight } from "@voltquote/schema";
import { counterText, type CounterLine, type CounterMessage } from "./counter-suite.js";

/** One line as the quote screen would show it. */
export interface ReadLine {
  raw_text: string;
  qty: number | null;
  uom: string | null;
  /** ERP description of the offered product. */
  description: string | null;
  light: TrafficLight;
}

export type AlignLines = (
  expected: Array<{ line_number: number; raw_text: string }>,
  got: ReadLine[],
) => Map<number, ReadLine>;

export interface CounterScore {
  messages: number;
  /** Lines a good counter rep would write. Each one is found, wrong or missed. */
  lines: number;
  /** Right product (or rightly none), quantity and unit. */
  found: number;
  /** Another product, quantity or unit than the buyer asked for. */
  wrong: number;
  /** No line, or no product although the catalog carries it. */
  missed: number;
  /** Lines nobody asked for. */
  false_lines: number;
  /** Lines that need a question, and how many of them were found and held for a person. */
  needs_question: number;
  correctly_doubtful: number;
  /** Lines that could be quoted as written, and how many of them were found but not GREEN. */
  clear: number;
  needless_doubt: number;
  /** GREEN on a line that is wrong, false or still needs a question. */
  wrong_greens: number;
  /** Messages with every line found, no false line and no wrong GREEN. */
  right_messages: number;
  /** One entry per problem. */
  problems: string[];
}

type Totals = Omit<CounterScore, "problems">;

export interface CounterScorecard {
  tuned: CounterScore;
  /** Totals only, so nobody tunes on the lines that failed. */
  held: Totals;
}

type Outcome = "found" | "wrong" | "missed";

function outcome(want: CounterLine, got: ReadLine | undefined): Outcome {
  if (!got) return "missed";
  const tooVague = want.sku === null && want.ask.length > 0;
  if (!tooVague) {
    if (want.sku && !got.description) return "missed";
    if (want.sku ? !want.sku.test(got.description!) : got.description) return "wrong";
  }
  return got.qty === want.qty && (want.uom === null || got.uom === want.uom) ? "found" : "wrong";
}

export function scoreCounterMessages(
  messages: CounterMessage[],
  read: (text: string) => ReadLine[],
  align: AlignLines,
): CounterScore {
  const score: CounterScore = {
    messages: messages.length,
    lines: 0,
    found: 0,
    wrong: 0,
    missed: 0,
    false_lines: 0,
    needs_question: 0,
    correctly_doubtful: 0,
    clear: 0,
    needless_doubt: 0,
    wrong_greens: 0,
    right_messages: 0,
    problems: [],
  };
  for (const message of messages) {
    const got = read(counterText(message));
    const aligned = align(
      message.lines.map((want, idx) => ({ line_number: idx, raw_text: want.said })),
      got,
    );
    const problems: string[] = [];
    message.lines.forEach((want, idx) => {
      const line = aligned.get(idx);
      const result = outcome(want, line);
      const green = line?.light === "GREEN";
      const asks = want.ask.length > 0;
      score.lines += 1;
      score[result] += 1;
      score[asks ? "needs_question" : "clear"] += 1;
      if (asks && result === "found" && !green) score.correctly_doubtful += 1;
      if (!asks && want.sku && result === "found" && !green) score.needless_doubt += 1;
      const wrongGreen = green && (asks || result !== "found");
      if (wrongGreen) score.wrong_greens += 1;
      if (wrongGreen || result !== "found") {
        problems.push(`${wrongGreen ? "WRONG GREEN" : result} | ${want.said} | ${show(line)}`);
      }
    });
    const used = new Set(aligned.values());
    for (const line of got) {
      if (used.has(line)) continue;
      const green = line.light === "GREEN";
      score.false_lines += 1;
      if (green) score.wrong_greens += 1;
      problems.push(`${green ? "WRONG GREEN (false line)" : "false line"} | ${line.raw_text} | ${show(line)}`);
    }
    if (problems.length === 0) score.right_messages += 1;
    score.problems.push(...problems.map((problem) => `${message.id} | ${problem}`));
  }
  return score;
}

function show(line: ReadLine | undefined): string {
  if (!line) return "no line";
  return `${line.qty ?? "?"} ${line.uom ?? "?"} ${line.description ?? "no product"} (${line.light})`;
}

// "wrong" is reported but not gated: a missed line that becomes a doubtful wrong one is not a step back.
const GATED = ["found", "false_lines", "wrong_greens"] as const;

/**
 * The eval fails when a change scores worse than this. After an improvement, copy the better
 * numbers here. The first score, with its failures, is in COUNTER_BASELINE.md.
 */
export const COUNTER_BASELINE: Record<keyof CounterScorecard, Pick<Totals, (typeof GATED)[number]>> = {
  tuned: { found: 79, false_lines: 20, wrong_greens: 4 },
  held: { found: 40, false_lines: 8, wrong_greens: 1 },
};

export function assertCounterGates(card: CounterScorecard): string[] {
  const failures: string[] = [];
  for (const set of ["tuned", "held"] as const) {
    for (const key of GATED) {
      const now = card[set][key];
      const base = COUNTER_BASELINE[set][key];
      const worse = key === "found" ? now < base : now > base;
      if (worse) failures.push(`counter language (${set}) ${key} ${now}, baseline ${base}`);
    }
  }
  return failures;
}

export function formatCounterScorecard(card: CounterScorecard): string {
  const of = (part: number, all: number) => `${part}/${all} (${all === 0 ? 100 : Math.round((part / all) * 100)}%)`;
  const row = (label: string, value: (score: Totals) => string) =>
    `${label.padEnd(26)}${value(card.tuned).padEnd(16)}${value(card.held)}`;
  return [
    `${"Counter language".padEnd(26)}${"to work on".padEnd(16)}held back`,
    "===================================================",
    row("Messages all right:", (s) => of(s.right_messages, s.messages)),
    row("Lines found:", (s) => of(s.found, s.lines)),
    row("Lines wrong:", (s) => of(s.wrong, s.lines)),
    row("Lines missed:", (s) => of(s.missed, s.lines)),
    row("False lines:", (s) => String(s.false_lines)),
    row("Correctly doubtful:", (s) => of(s.correctly_doubtful, s.needs_question)),
    row("Needless doubt:", (s) => of(s.needless_doubt, s.clear)),
    row("Wrong greens:", (s) => String(s.wrong_greens)),
  ].join("\n");
}
