import { resolve } from "node:path";
import { assertEvalGates, formatScorecard, runEval } from "./eval.js";

const dataDir = resolve(process.cwd().includes("ai-matching") ? "../../data/sandbox" : "data/sandbox");
const dumpMisses = process.argv.includes("--dump-misses");
const card = await runEval(dataDir, { dumpMisses });
console.log(formatScorecard(card));

const failures = assertEvalGates(card);
if (failures.length > 0) {
  for (const failure of failures) {
    console.error(`FAIL: ${failure}`);
  }
  process.exit(1);
}
