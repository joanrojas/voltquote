import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { buildReaderPrompt, type ReaderInput } from "./reader.js";

/** One real model call, saved as it came back. Written only by reader-record-cli.ts. */
export interface ReaderRecording {
  id: string;
  /** Hash of the exact prompt, so an answer is never replayed for another prompt or message. */
  prompt_sha256: string;
  model: string;
  effort: string;
  recorded_at: string;
  /** Raw answer, including any mistake. */
  answer: string;
  usage: {
    input_tokens: number;
    cache_write_tokens: number;
    cache_read_tokens: number;
    output_tokens: number;
  };
  /** As reported by the client, at list price. */
  cost_usd: number;
  api_ms: number;
}

export type Recordings = Map<string, ReaderRecording>;

export function promptHash(input: ReaderInput): string {
  const { system, user } = buildReaderPrompt(input);
  return createHash("sha256").update(JSON.stringify([system, user])).digest("hex");
}

export function loadRecordings(path: string): Recordings {
  if (!existsSync(path)) return new Map();
  const rows = JSON.parse(readFileSync(path, "utf8")) as ReaderRecording[];
  return new Map(rows.map((row) => [row.prompt_sha256, row]));
}

export function recordingFor(recordings: Recordings, input: ReaderInput): ReaderRecording {
  const recording = recordings.get(promptHash(input));
  if (!recording) throw new Error("no recorded answer for this message and prompt; run `npm run reader:record`");
  return recording;
}
