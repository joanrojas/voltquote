import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateSandbox } from "../src/generate.js";
import { generateCustomers } from "../src/customers.js";
import type { CatalogSku } from "../src/catalog.js";
import type { Wa04GoldenRfq } from "../src/golden-wa04.js";

const BUYER_VISIBLE_SCAFFOLDING = /tramp|trap/i;
const tempDirs: string[] = [];

function sandboxTempDir(prefix: string): string {
  const outDir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(outDir);
  return outDir;
}

describe("WA-04 voice and handwritten Golden fixtures", () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the 59 typed Golden RFQs and writes a separate WA-04 suite", async () => {
    const outDir = sandboxTempDir("vq-wa04-");
    const result = await generateSandbox({ outDir });
    expect(result.golden_rfq_count).toBe(59);

    const typed = JSON.parse(readFileSync(join(outDir, "golden_rfqs.json"), "utf8")) as Array<{ id: string }>;
    expect(typed).toHaveLength(59);
    expect(typed.every((rfq) => !rfq.id.startsWith("GOLD-VOICE-") && !rfq.id.startsWith("GOLD-PHOTO-"))).toBe(true);

    const wa04 = JSON.parse(readFileSync(join(outDir, "golden_rfqs_wa04.json"), "utf8")) as Wa04GoldenRfq[];
    expect(wa04.length).toBeGreaterThanOrEqual(12);
    expect(wa04.length).toBeLessThanOrEqual(16);
    expect(wa04.filter((rfq) => rfq.eval_channel === "voice_transcript").length).toBeGreaterThanOrEqual(6);
    expect(wa04.filter((rfq) => rfq.eval_channel === "handwritten_photo").length).toBeGreaterThanOrEqual(6);
    const lines = wa04.reduce((n, rfq) => n + rfq.lines.length, 0);
    expect(lines).toBeGreaterThanOrEqual(50);
    expect(lines).toBeLessThanOrEqual(70);
  });

  it("references real sandbox SKUs and customers and keeps buyer-visible titles clean", async () => {
    const outDir = sandboxTempDir("vq-wa04-refs-");
    await generateSandbox({ outDir });
    const wa04 = JSON.parse(readFileSync(join(outDir, "golden_rfqs_wa04.json"), "utf8")) as Wa04GoldenRfq[];
    const skus = readFileSync(join(outDir, "skus.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as CatalogSku);
    const skuIds = new Set(skus.map((s) => s.erp_sku_id));
    const customerIds = new Set(generateCustomers().map((c) => c.erp_customer_id));

    for (const rfq of wa04) {
      expect(rfq.title, rfq.id).not.toMatch(BUYER_VISIBLE_SCAFFOLDING);
      expect(rfq.title, rfq.id).not.toMatch(/golden/i);
      expect(customerIds.has(rfq.customer_erp_id), rfq.id).toBe(true);
      expect(rfq.channel).toBe("WHATSAPP");
      expect(rfq.source_kind).toBe("WHATSAPP_TEXT");
      for (const line of rfq.lines) {
        if (line.expected_erp_sku_id) {
          expect(skuIds.has(line.expected_erp_sku_id), `${rfq.id} ${line.expected_erp_sku_id}`).toBe(true);
        }
      }
    }
  });

  it("covers UoM traps, unsafe-mount lines, and scribbled price annotations", async () => {
    const outDir = sandboxTempDir("vq-wa04-traps-");
    await generateSandbox({ outDir });
    const wa04 = JSON.parse(readFileSync(join(outDir, "golden_rfqs_wa04.json"), "utf8")) as Wa04GoldenRfq[];
    const blob = wa04.map((rfq) => `${rfq.raw_message}\n${rfq.lines.map((l) => l.raw_text).join("\n")}`).join("\n");
    expect(blob).toMatch(/dos rollos de cien metros/i);
    expect(blob).toMatch(/un carrete de mil metros/i);
    expect(blob).toMatch(/cuarenta metros de cable del doce/i);
    expect(blob).toMatch(/poliducto del dos/i);
    expect(blob).toMatch(/pastilla QO del 20/i);
    expect(blob).toMatch(/fusible del 60/i);
    expect(blob).toMatch(/Q0120/);
    expect(blob).toMatch(/1\/O/);
    expect(blob).toMatch(/~ \$180/);
    expect(blob).toMatch(/aprox \$1,500 mxn/);
    expect(wa04.some((rfq) => rfq.lines.some((line) => line.allow_equivalent))).toBe(true);
  });
});
