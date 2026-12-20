import { resolve } from "node:path";
import { formatScorecard, runEval } from "./eval.js";

const dataDir = resolve(process.cwd().includes("ai-matching") ? "../../data/sandbox" : "data/sandbox");
const card = await runEval(dataDir);
console.log(formatScorecard(card));
if (card.pricing_uom_error_rate !== 0) {
  console.error("FAIL: deterministic pricing engine UoM/arithmetic error rate must be 0%");
  process.exit(1);
}
if (card.rfq_count < 50) {
  console.error("FAIL: expected 50+ Golden RFQs");
  process.exit(1);
}
