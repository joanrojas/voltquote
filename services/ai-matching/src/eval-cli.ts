import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertEvalGates, formatScorecard, openLineReader, runEval } from "./eval.js";
import { formatReaderScorecard, runReaderEval } from "./reader-eval.js";

const dataDir = resolve(process.cwd().includes("ai-matching") ? "../../data/sandbox" : "data/sandbox");
const dumpMisses = process.argv.includes("--dump-misses");
const card = await runEval(dataDir, { dumpMisses });
console.log(formatScorecard(card));
if (process.argv.includes("--counter-problems")) {
  console.log(["", ...(card.counter?.tuned.problems ?? [])].join("\n"));
}

// Report only: the AI reader is not in the quoting path. A missing recording still fails the run.
const recordings = fileURLToPath(new URL("../fixtures/reader", import.meta.url));
const reader = runReaderEval(recordings, await openLineReader(dataDir));
console.log(`\n${formatReaderScorecard(reader, card.counter!)}`);
if (process.argv.includes("--reader-problems")) console.log(["", ...reader.tuned.problems].join("\n"));

const failures = assertEvalGates(card);
if (failures.length > 0) {
  for (const failure of failures) {
    console.error(`FAIL: ${failure}`);
  }
  process.exit(1);
}
