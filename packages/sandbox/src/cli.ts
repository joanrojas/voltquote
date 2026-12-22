import { generateSandbox } from "./generate.js";
import { sandboxOutDir } from "./out-dir.js";

const outDir = sandboxOutDir(process.cwd());

const result = await generateSandbox({ outDir });
console.log(
  `Sandbox generado: ${result.sku_count} SKUs, ${result.golden_rfq_count} Golden RFQs, ${result.brand_equivalent_count} equivalentes → ${result.outDir}`,
);
