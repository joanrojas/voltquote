import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CanonicalSkuRecordSchema } from "@voltquote/schema";
import { generateSandbox } from "../src/generate.js";
import { generateCustomers } from "../src/customers.js";
import {
  DEMO_RESEND_CATCH_ALL_ALIAS,
  demoChannelRoutes,
} from "../src/channel-routes.js";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { assertEquivalentSymmetry, mountsAreCompatible } from "../src/equivalents.js";
import type { BrandEquivalent } from "@voltquote/schema";
import type { CatalogSku } from "../src/catalog.js";

const BUYER_VISIBLE_SCAFFOLDING = /tramp|trap|golden/i;
const MINIATURE_BREAKER_SERIES = new Set(["QO", "QOB", "QP", "SH200", "BR"]);
const FUSE_CLASS_VOLTAGE_V: Record<string, number> = {
  "FRS-R": 600,
  LPJ: 600,
  "KTN-R": 250,
  "LPN-RK": 250,
  "TRS-R": 600,
  A6D: 600,
};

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

  it("keeps 1P miniature breakers below 100 A and fuse voltages aligned with class", async () => {
    const outDir = sandboxTempDir("vq-specs-");
    await generateSandbox({ outDir });
    const skus = readFileSync(join(outDir, "skus.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as CatalogSku);

    const unrealistic1p = skus.filter(
      (s) =>
        s.category === "breaker" &&
        MINIATURE_BREAKER_SERIES.has(s.structured_specs.series ?? "") &&
        s.structured_specs.poles === 1 &&
        (s.structured_specs.amps ?? 0) >= 100,
    );
    expect(unrealistic1p).toEqual([]);
    expect(skus.some((s) => s.erp_sku_id === "QO2100" && s.structured_specs.amps === 100)).toBe(true);
    expect(skus.some((s) => s.erp_sku_id === "SQD-HDL3100")).toBe(true);

    const fuses = skus.filter((s) => s.category === "fuse" && s.structured_specs.fuse_class);
    expect(fuses.length).toBeGreaterThan(0);
    for (const fuse of fuses) {
      const expected = FUSE_CLASS_VOLTAGE_V[fuse.structured_specs.fuse_class ?? ""];
      expect(expected, fuse.erp_sku_id).toBeDefined();
      expect(fuse.structured_specs.voltage_v, fuse.erp_sku_id).toBe(expected);
      expect(fuse.raw_description, fuse.erp_sku_id).toContain(`${expected}V`);
      const inverted = expected === 250 ? "600V" : "250V";
      expect(fuse.raw_description, fuse.erp_sku_id).not.toContain(inverted);
    }
  });

  it("strips tramp/trap/golden scaffolding from buyer-visible customer and RFQ names", async () => {
    const outDir = sandboxTempDir("vq-hygiene-");
    await generateSandbox({ outDir });
    const customers = generateCustomers();
    for (const customer of customers) {
      expect(customer.legal_name, customer.erp_customer_id).not.toMatch(BUYER_VISIBLE_SCAFFOLDING);
    }
    const trapCustomer = customers.find((c) => c.erp_customer_id === "CLI-0900");
    expect(trapCustomer?.legal_name).toBe("Instalaciones Eléctricas Regiomontanas S.A. de C.V.");
    expect(trapCustomer?.price_list_code).toBe("TIER_TRAP_MARGIN");
    expect(trapCustomer?.default_discount_pct).toBe(28);

    const goldens = JSON.parse(readFileSync(join(outDir, "golden_rfqs.json"), "utf8")) as Array<{
      id: string;
      title: string;
    }>;
    expect(goldens.some((g) => g.id === "GOLD-TRAP-06")).toBe(true);
    for (const rfq of goldens) {
      expect(rfq.title, rfq.id).not.toMatch(BUYER_VISIBLE_SCAFFOLDING);
    }
  });

  it("seeds the demo Resend catch-all onto channel_routes for the sandbox tenant", async () => {
    const outDir = sandboxTempDir("vq-routes-");
    await generateSandbox({ outDir });
    const routes = JSON.parse(readFileSync(join(outDir, "channel_routes.json"), "utf8")) as ReturnType<
      typeof demoChannelRoutes
    >;
    expect(routes).toEqual(demoChannelRoutes());
    expect(routes).toHaveLength(1);
    expect(routes[0]?.channel).toBe("email");
    expect(routes[0]?.address_or_phone_id).toBe(DEMO_RESEND_CATCH_ALL_ALIAS);
    expect(routes[0]?.distributor_id).toBe(SANDBOX_DISTRIBUTOR_ID);
    expect(routes[0]?.active).toBe(true);
  });
});
