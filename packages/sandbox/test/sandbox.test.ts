import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CanonicalSkuRecordSchema } from "@voltquote/schema";
import { generateSandbox } from "../src/generate.js";

describe("sandbox generator", () => {
  it("builds 2,500 SKUs, 300–500 equivalents, and 50+ Golden RFQs", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "vq-sandbox-"));
    const result = await generateSandbox({ outDir });
    expect(result.sku_count).toBe(2500);
    expect(result.golden_rfq_count).toBeGreaterThanOrEqual(50);
    expect(result.brand_equivalent_count).toBeGreaterThanOrEqual(300);
    expect(result.brand_equivalent_count).toBeLessThanOrEqual(500);

    const manifest = JSON.parse(readFileSync(join(outDir, "manifest.json"), "utf8"));
    expect(manifest.legal_name).toContain("Distribuidora Eléctrica del Norte");
    expect(manifest.duplicate_sku_count / manifest.sku_count).toBeGreaterThan(0.04);
    expect(manifest.duplicate_sku_count / manifest.sku_count).toBeLessThan(0.06);
    expect(manifest.stale_copper_count / manifest.copper_sku_count).toBeGreaterThan(0.06);
    expect(manifest.stale_copper_count / manifest.copper_sku_count).toBeLessThan(0.1);

    const firstSku = JSON.parse(readFileSync(join(outDir, "skus.jsonl"), "utf8").split("\n")[0]!);
    expect(CanonicalSkuRecordSchema.parse(firstSku).raw_description).toBe(
      firstSku.raw_description,
    );
    expect(firstSku.raw_description).toBe(firstSku.raw_description.toUpperCase());
  });
});
