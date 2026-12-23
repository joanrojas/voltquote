import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { counterText, type CounterMessage } from "./counter-suite.js";
import { HELD_COUNTER_MESSAGES } from "./counter-messages-held.js";
import { COUNTER_MESSAGES } from "./counter-messages.js";
import { buildReaderPrompt, type ReaderPrompt } from "./reader.js";
import { READER_PROBES, type ReaderProbe } from "./reader-probes.js";
import { loadRecordings, promptHash, type ReaderRecording } from "./reader-recordings.js";

/**
 * Records real model answers for `npm run eval`. Development only, never run by CI or the app:
 *   npm run reader:record -w @voltquote/ai-matching -- tuned|held|probes [--limit N]
 *
 * It uses the developer's signed-in Claude Code, so the repository needs no API key. Messages that
 * already have an answer for the current prompt are skipped, so an answer is never re-rolled.
 */
const MODEL = "claude-opus-5-5";
const EFFORT = "low";
const PARALLEL = 4;
const TIMEOUT_MS = 180_000;

const probe = (message: CounterMessage): ReaderProbe => ({ id: message.id, source: "text", text: counterText(message) });
const SETS: Record<string, () => ReaderProbe[]> = {
  tuned: () => COUNTER_MESSAGES.map(probe),
  held: () => HELD_COUNTER_MESSAGES.map(probe),
  probes: () => READER_PROBES,
};

interface CliResult {
  is_error: boolean;
  num_turns: number;
  stop_reason: string;
  result: string;
  duration_api_ms: number;
  total_cost_usd: number;
  modelUsage: Record<string, unknown>;
  usage: {
    input_tokens: number;
    cache_creation_input_tokens: number;
    cache_read_input_tokens: number;
    output_tokens: number;
  };
}

// An empty folder and safe mode: no project files, tools, memory or MCP servers reach the model.
const cwd = mkdtempSync(join(tmpdir(), "reader-"));

function callModel(prompt: ReaderPrompt): Promise<CliResult> {
  const args = [
    ...["-p", "--model", MODEL, "--effort", EFFORT, "--system-prompt", prompt.system],
    ...["--tools", "", "--safe-mode", "--strict-mcp-config", "--no-chrome", "--disable-slash-commands"],
    ...["--no-session-persistence", "--output-format", "json"],
  ];
  const env = { ...process.env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" };
  return new Promise((done, fail) => {
    const options = { cwd, env, timeout: TIMEOUT_MS, maxBuffer: 10_000_000 };
    const child = execFile("claude", args, options, (error, stdout) => {
      if (error) return fail(new Error(`claude exited with ${error.code ?? error.signal}`));
      try {
        done(JSON.parse(stdout) as CliResult);
      } catch {
        fail(new Error("claude did not answer with JSON"));
      }
    });
    child.stdin!.end(prompt.user);
  });
}

async function record(message: ReaderProbe): Promise<ReaderRecording> {
  const out = await callModel(buildReaderPrompt(message));
  if (out.is_error || out.stop_reason !== "end_turn" || out.num_turns !== 1) {
    throw new Error(`${message.id}: call did not finish (${out.stop_reason})`);
  }
  if (Object.keys(out.modelUsage).join() !== MODEL) throw new Error(`${message.id}: another model took part`);
  return {
    id: message.id,
    prompt_sha256: promptHash(message),
    model: MODEL,
    effort: EFFORT,
    recorded_at: new Date().toISOString(),
    answer: out.result,
    usage: {
      input_tokens: out.usage.input_tokens,
      cache_write_tokens: out.usage.cache_creation_input_tokens,
      cache_read_tokens: out.usage.cache_read_input_tokens,
      output_tokens: out.usage.output_tokens,
    },
    cost_usd: out.total_cost_usd,
    api_ms: out.duration_api_ms,
  };
}

const name = process.argv[2] ?? "";
const messages = SETS[name]?.();
if (!messages) throw new Error("usage: reader-record-cli tuned|held|probes [--limit N]");
const limitAt = process.argv.indexOf("--limit");
const limit = limitAt > 0 ? Number(process.argv[limitAt + 1]) : Infinity;
const path = resolve(`fixtures/reader/${name}.json`);

const saved = loadRecordings(path);
const kept = new Map<string, ReaderRecording>();
for (const message of messages) {
  const recording = saved.get(promptHash(message));
  if (recording) kept.set(message.id, recording);
}
const pending = messages.filter((message) => !kept.has(message.id)).slice(0, limit);
const asked = pending.length;

function save(): void {
  const rows = messages!.flatMap((message) => kept.get(message.id) ?? []);
  writeFileSync(path, `[\n${rows.map((row) => JSON.stringify(row)).join(",\n")}\n]\n`);
}

let failed = 0;
async function work(): Promise<void> {
  for (let message = pending.shift(); message; message = pending.shift()) {
    try {
      kept.set(message.id, await record(message));
      save();
    } catch (error) {
      failed += 1;
      console.error(error instanceof Error ? error.message : "call failed");
    }
  }
}
await Promise.all(Array.from({ length: PARALLEL }, work));

const cost = [...kept.values()].reduce((sum, row) => sum + row.cost_usd, 0);
console.log(`${name}: ${asked - failed} recorded, ${failed} failed, ${kept.size}/${messages.length} saved, $${cost.toFixed(4)}`);
if (failed > 0) process.exit(1);
