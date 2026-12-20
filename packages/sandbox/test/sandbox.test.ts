import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CanonicalSkuRecordSchema } from "@voltquote/schema";
import { generateSandbox } from "../src/generate.js";
import { assertEquivalentSymmetry, mountsAreCompatible } from "../src/equivalents.js";
import type { BrandEquivalent } from "@voltquote/schema";
import type { CatalogSku } from "../src/catalog.js";

const tempDirs: string[] = [];

function sandboxTempDir(prefix: string): string {
  const outDir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(outDir);
  return outDir;
}

describe("sandbox generator", () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("builds 2,500 SKUs, 400–550 equivalents, and 55+ Golden RFQs", async () => {
    const outDir = sandboxTempDir("vq-sandbox-");
    const result = await generateSandbox({ outDir });
    expect(result.sku_count).toBe(2500);
    expect(result.golden_rfq_count).toBeGreaterThanOrEqual(55);
    expect(result.brand_equivalent_count).toBeGreaterThanOrEqual(400);
    expect(result.brand_equivalent_count).toBeLessThanOrEqual(550);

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

  it("covers all 9 electrical categories with unique Golden RFQ bodies and ≥60 SKUs", async () => {
    const outDir = sandboxTempDir("vq-golden-");
    await generateSandbox({ outDir });
    const goldens = JSON.parse(readFileSync(join(outDir, "golden_rfqs.json"), "utf8")) as Array<{
      id: string;
      raw_message: string | null;
      lines: Array<{ raw_text: string; expected_erp_sku_id: string | null }>;
    }>;
    const skus = readFileSync(join(outDir, "skus.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as CatalogSku);
    const skuById = new Map(skus.map((s) => [s.erp_sku_id, s]));
    const bodies = goldens.map((g) => `${g.raw_message}|${g.lines.map((l) => l.raw_text).join("||")}`);
    expect(new Set(bodies).size).toBe(goldens.length);
    const expected = new Set(goldens.flatMap((g) => g.lines.map((l) => l.expected_erp_sku_id).filter(Boolean)));
    expect(expected.size).toBeGreaterThanOrEqual(60);
    const categories = new Set([...expected].map((id) => skuById.get(id!)?.category));
    for (const category of [
      "breaker",
      "load_center",
      "cable",
      "conduit",
      "contactor",
      "fuse",
      "enclosure",
      "wiring_device",
      "lighting",
    ]) {
      expect(categories.has(category as CatalogSku["category"])).toBe(true);
    }
  });

  it("keeps BrandEquivalent pairs 100% bidirectional and blocks unsafe mounts", async () => {
    const outDir = sandboxTempDir("vq-eq-");
    await generateSandbox({ outDir });
    const equivalents = JSON.parse(readFileSync(join(outDir, "brand_equivalents.json"), "utf8")) as BrandEquivalent[];
    expect(assertEquivalentSymmetry(equivalents)).toEqual([]);
    const skus = readFileSync(join(outDir, "skus.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as CatalogSku);
    const byMpn = new Map(skus.map((s) => [s.manufacturer_part_number, s]));
    for (const row of equivalents) {
      const source = byMpn.get(row.source_mpn);
      const target = byMpn.get(row.target_mpn);
      if (!source || !target) continue;
      if (!mountsAreCompatible(source, target)) {
        expect(row.mount_compatible).toBe(false);
        expect(row.equivalence_type).not.toBe("DROP_IN");
      }
    }
    expect(equivalents.some((r) => r.source_mpn.startsWith("LC1D") || r.target_mpn.startsWith("LC1D"))).toBe(true);
    expect(equivalents.some((r) => /FRS-R|TRS-R|LPN-RK|A6D/.test(`${r.source_mpn}${r.target_mpn}`))).toBe(true);
    expect(equivalents.some((r) => /HDL3|3VA|TMAX/.test(`${r.source_mpn}${r.target_mpn}`))).toBe(true);
  });

  it("gives sandbox duplicates realistic ERP traits without relying on -DUP suffixes", async () => {
    const outDir = sandboxTempDir("vq-dup-");
    await generateSandbox({ outDir });
    const skus = readFileSync(join(outDir, "skus.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as CatalogSku);
    const duplicates = skus.filter((s) => !s.is_active || s.manufacturer_part_number === "*" || s.updated_at.startsWith("2026-11-02"));
    expect(duplicates.length).toBeGreaterThan(50);
    expect(duplicates.every((s) => !/-DUP\d+$/.test(s.erp_sku_id))).toBe(true);
    expect(duplicates.some((s) => s.is_active === false)).toBe(true);
    expect(duplicates.some((s) => s.manufacturer_part_number === "*")).toBe(true);
  });
});
