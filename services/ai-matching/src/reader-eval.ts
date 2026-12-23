import { join } from "node:path";
import { scoreCounterMessages, type CounterScore, type CounterScorecard, type ReadLine } from "./counter-eval.js";
import { counterText, type CounterMessage } from "./counter-suite.js";
import { HELD_COUNTER_MESSAGES } from "./counter-messages-held.js";
import { COUNTER_MESSAGES } from "./counter-messages.js";
import { alignExtractedLines, type LineReader } from "./eval.js";
import { explicitMpn, type ExtractedLine } from "./extract.js";
import { ReaderContractError, verifyReading, type Reading, type ReadingLine } from "./reader.js";
import { loadRecordings, recordingFor, type Recordings } from "./reader-recordings.js";
import { parseMexicanElectricalQuery } from "./slang.js";

type Totals = Omit<CounterScore, "problems">;

export interface ReaderSetScore {
  totals: Totals;
  /** Answers that broke the output contract. They count as an empty reading. */
  rejected_answers: number;
  /** Values dropped because the message does not support them. */
  discarded_values: number;
  /** Rows with a product and a number that no line uses. */
  unread_rows: number;
  cost_usd: { mean: number; total: number };
  api_ms: { mean: number; p50: number; p95: number };
  tokens: { input: number; output: number };
}

export interface ReaderScorecard {
  model: string;
  tuned: ReaderSetScore & { problems: string[] };
  /** Totals only, so nobody tunes on the lines that failed. */
  held: ReaderSetScore;
}

/** "una docena" and "2 cientos" need a conversion, so they stay a question. */
const COUNT_BY_GROUP = /(?<!\p{L})(?:docenas?|cientos?|millar(?:es)?|par(?:es)?)(?!\p{L})/iu;

/**
 * Hands a checked reading to the same parser, matcher and pricing as the rules, so the scorecard
 * compares reading only. Every number and unit here is parsed by code from the buyer's words.
 */
export function toExtractedLine(line: ReadingLine, index: number): ExtractedLine {
  const words = (spans: Array<ReadingLine["product"]>) => spans.flatMap((span) => span?.text ?? []);
  const isCable = line.gauge && !/cable|alambre/i.test(line.product?.text ?? "");
  const item = [
    ...(isCable ? ["cable"] : []),
    ...words([line.product, ...line.details]),
    ...(line.gauge ? ["cal", line.gauge.text] : []),
    // The matcher takes one brand. The buyer's first choice goes first.
    ...words([line.poles, line.color, line.brands[0] ?? null]),
  ].join(" ");
  const grouped = COUNT_BY_GROUP.test(`${line.quantity?.text ?? ""} ${line.unit?.text ?? ""}`);
  const count = grouped ? [] : words([line.quantity, line.unit]);
  const phrase = [...count, item].join(" ").replace(/\s+/g, " ").trim();
  const parsed = parseMexicanElectricalQuery(phrase);
  // Read the count on its own words, so "un flexometro de 5m" is one piece and not 5 m.
  const counted = line.quantity && !grouped ? parseMexicanElectricalQuery(count.join(" ")) : null;
  const pieces = counted && counted.qty === null ? parseMexicanElectricalQuery(`${count.join(" ")} piezas`) : counted;
  return {
    line_number: index + 1,
    raw_text: phrase,
    source_ref: {},
    parsed_qty: pieces?.qty ?? null,
    parsed_uom: pieces?.uom ?? parsed.uom,
    parsed_brand: parsed.brand,
    parsed_mpn: explicitMpn(phrase, parsed.mpn_guess),
    parsed_sku: null,
  };
}

function scoreSet(messages: CounterMessage[], recordings: Recordings, readLine: LineReader) {
  const rows = messages.map((message) => recordingFor(recordings, { source: "text", text: counterText(message) }));
  const answers = new Map(messages.map((message, idx) => [counterText(message), rows[idx]!.answer]));
  let rejected_answers = 0;
  let discarded_values = 0;
  let unread_rows = 0;
  const read = (text: string): ReadLine[] => {
    let reading: Reading;
    try {
      reading = verifyReading(text, answers.get(text)!);
    } catch (error) {
      if (!(error instanceof ReaderContractError)) throw error;
      rejected_answers += 1;
      return [];
    }
    discarded_values += reading.discarded.length;
    unread_rows += reading.unread.length;
    return reading.lines.map((line, idx) => ({ ...readLine(toExtractedLine(line, idx)), raw_text: line.said.text }));
  };
  const { problems, ...totals } = scoreCounterMessages(messages, read, alignExtractedLines);
  const cost = rows.map((row) => row.cost_usd);
  const time = rows.map((row) => row.api_ms).sort((a, b) => a - b);
  const at = (p: number) => time[Math.ceil(p * time.length) - 1] ?? 0;
  const score: ReaderSetScore = {
    totals,
    rejected_answers,
    discarded_values,
    unread_rows,
    cost_usd: { mean: mean(cost), total: sum(cost) },
    api_ms: { mean: mean(time), p50: at(0.5), p95: at(0.95) },
    tokens: {
      input: mean(rows.map(({ usage: u }) => u.input_tokens + u.cache_write_tokens + u.cache_read_tokens)),
      output: mean(rows.map(({ usage }) => usage.output_tokens)),
    },
  };
  return { score, problems, models: rows.map((row) => `${row.model} (effort ${row.effort})`) };
}

const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);
const mean = (values: number[]): number => (values.length === 0 ? 0 : sum(values) / values.length);

/** Replays the recorded answers. Fails when a message has none for the current prompt. */
export function runReaderEval(recordingsDir: string, readLine: LineReader): ReaderScorecard {
  const load = (set: string) => loadRecordings(join(recordingsDir, `${set}.json`));
  const tuned = scoreSet(COUNTER_MESSAGES, load("tuned"), readLine);
  const held = scoreSet(HELD_COUNTER_MESSAGES, load("held"), readLine);
  return {
    model: [...new Set([...tuned.models, ...held.models])].join(", "),
    tuned: { ...tuned.score, problems: tuned.problems },
    held: held.score,
  };
}

export function formatReaderScorecard(card: ReaderScorecard, rules: CounterScorecard): string {
  const of = (part: number, all: number) => `${part}/${all} (${all === 0 ? 100 : Math.round((part / all) * 100)}%)`;
  const row = (label: string, cells: string[]) => label.padEnd(24) + cells.map((cell) => cell.padEnd(14)).join("").trimEnd();
  const compare = (label: string, value: (score: Totals) => string) =>
    row(label, [rules.tuned, card.tuned.totals, rules.held, card.held.totals].map(value));
  const perCall = (label: string, value: (score: ReaderSetScore) => string) =>
    row(label, ["-", value(card.tuned), "-", value(card.held)]);
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  return [
    `AI reader in shadow: ${card.model}. Recorded answers; no quote uses it.`,
    row("", ["to work on", "", "held back"]),
    row("", ["rules", "AI", "rules", "AI"]),
    "=".repeat(76),
    compare("Messages all right:", (s) => of(s.right_messages, s.messages)),
    compare("Lines found:", (s) => of(s.found, s.lines)),
    compare("Lines wrong:", (s) => of(s.wrong, s.lines)),
    compare("Lines missed:", (s) => of(s.missed, s.lines)),
    compare("False lines:", (s) => String(s.false_lines)),
    compare("Correctly doubtful:", (s) => of(s.correctly_doubtful, s.needs_question)),
    compare("Needless doubt:", (s) => of(s.needless_doubt, s.clear)),
    compare("Wrong greens:", (s) => String(s.wrong_greens)),
    perCall("Rejected answers:", (s) => String(s.rejected_answers)),
    perCall("Discarded values:", (s) => String(s.discarded_values)),
    perCall("Rows left unread:", (s) => String(s.unread_rows)),
    perCall("Cost per message:", (s) => `$${s.cost_usd.mean.toFixed(4)}`),
    perCall("Time per message:", (s) => seconds(s.api_ms.mean)),
    perCall("  median:", (s) => seconds(s.api_ms.p50)),
    perCall("  95th percentile:", (s) => seconds(s.api_ms.p95)),
    perCall("Input tokens:", (s) => s.tokens.input.toFixed(0)),
    perCall("Output tokens:", (s) => s.tokens.output.toFixed(0)),
  ].join("\n");
}
