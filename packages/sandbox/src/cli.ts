import { resolve } from "node:path";
import { generateSandbox } from "./generate.js";

const outDir = resolve(process.cwd().includes("packages/sandbox") ? "../../data/sandbox" : "data/sandbox");

const result = await generateSandbox({ outDir });
console.log(
  `Sandbox generado: ${result.sku_count} SKUs, ${result.golden_rfq_count} Golden RFQs, ${result.brand_equivalent_count} equivalentes → ${result.outDir}`,
);
