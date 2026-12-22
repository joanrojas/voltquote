import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { approveQuote, createRfq, getWorkspace, patchQuoteLine } from "../src/lib/quote-service";
import { renderApprovedQuotePdf } from "../src/lib/pdf/render-quote-pdf";
import nextConfig from "../../next.config";
import appsWebNextConfig from "../next.config";
import { resetAll, sandboxTenant } from "./helpers";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const STANDARD_FONT_FILES = [
  "Helvetica.cjs",
  "HelveticaBold.cjs",
  "HelveticaOblique.cjs",
  "HelveticaBoldOblique.cjs",
  "chunks/standardGlyphNames-DNHAb7rp.cjs",
];

async function approveSampleQuote(idempotencyPrefix: string) {
  const tenant = await sandboxTenant();
  const created = await createRfq(tenant, { pasted_text: "3 pastillas QO 1P 20A", customer_erp_id: "CLI-0482" }, `${idempotencyPrefix}-rfq`);
  let version = created.quote.version;
  for (const line of created.quote_lines) {
    if (line.flags.includes("UOM_CONVERTED")) {
      const patched = await patchQuoteLine(tenant, created.rfq.id, line.id, {
        expected_quote_version: version,
        confirm_uom: true,
      });
      version = patched.quote_version;
    }
    if (line.flags.includes("STALE_COPPER")) {
      const patched = await patchQuoteLine(tenant, created.rfq.id, line.id, {
        expected_quote_version: version,
        confirm_stale_copper: true,
      });
      version = patched.quote_version;
    }
    if (line.traffic_light === "RED") {
      const patched = await patchQuoteLine(tenant, created.rfq.id, line.id, {
        expected_quote_version: version,
        status_override: "POR_COTIZAR",
      });
      version = patched.quote_version;
    }
  }
  const latest = await getWorkspace(tenant, created.rfq.id);
  const approved = await approveQuote(tenant, created.rfq.id, latest.quote.version, `${idempotencyPrefix}-approve`);
  return { tenant, rfqId: created.rfq.id, approved };
}

describe("Vercel pdfkit standard fonts for quote PDF export", () => {
  beforeEach(() => {
    resetAll();
  });

  it("keeps pdfkit external and traces standard-fonts into the PDF export function", () => {
    for (const config of [nextConfig, appsWebNextConfig]) {
      expect(config.serverExternalPackages).toEqual(
        expect.arrayContaining(["@react-pdf/renderer", "@react-pdf/font", "pdfkit"]),
      );
      const includes = config.outputFileTracingIncludes ?? {};
      const exportIncludes = [
        ...(includes["/api/rfqs/[id]/export/pdf"] ?? []),
        ...(includes["/api/rfqs/**"] ?? []),
      ];
      expect(exportIncludes.some((glob) => glob.includes("pdfkit/js/standard-fonts"))).toBe(true);
      expect(exportIncludes.some((glob) => glob.includes("pdfkit/js/data"))).toBe(true);
    }

    const rootSource = readFileSync(resolve(repoRoot, "next.config.ts"), "utf8");
    expect(rootSource).toMatch(/serverExternalPackages:[\s\S]*"pdfkit"/);
    expect(rootSource).toMatch(/outputFileTracingIncludes:[\s\S]*pdfkit\/js\/standard-fonts/);

    const pdfkitDir = resolve(repoRoot, "node_modules/pdfkit");
    for (const relative of STANDARD_FONT_FILES) {
      expect(existsSync(resolve(pdfkitDir, "js/standard-fonts", relative))).toBe(true);
    }
    expect(existsSync(resolve(pdfkitDir, "js/data/sRGB_IEC61966_2_1.icc"))).toBe(true);
    expect(existsSync(resolve(pdfkitDir, "js/pdfkit.node.mjs"))).toBe(true);
  });

  it("registers Helvetica before @react-pdf/renderer loads", () => {
    const renderSource = readFileSync(resolve(repoRoot, "src/lib/pdf/render-quote-pdf.ts"), "utf8");
    const documentSource = readFileSync(resolve(repoRoot, "src/lib/pdf/quote-document.tsx"), "utf8");
    const registerSource = readFileSync(resolve(repoRoot, "src/lib/pdf/register-pdfkit-standard-fonts.ts"), "utf8");

    expect(renderSource.indexOf('import "./register-pdfkit-standard-fonts"')).toBeGreaterThanOrEqual(0);
    expect(renderSource.indexOf('import "./register-pdfkit-standard-fonts"')).toBeLessThan(
      renderSource.indexOf('from "@react-pdf/renderer"'),
    );
    expect(documentSource.indexOf('import "./register-pdfkit-standard-fonts"')).toBeGreaterThanOrEqual(0);
    expect(documentSource.indexOf('import "./register-pdfkit-standard-fonts"')).toBeLessThan(
      documentSource.indexOf('from "@react-pdf/renderer"'),
    );
    expect(registerSource).toContain('from "pdfkit/standard-fonts/Helvetica"');
    expect(registerSource).toContain('from "pdfkit/standard-fonts/HelveticaBold"');
    expect(registerSource).toContain("registerStdFonts(");
  });

  it("renders an approved quote PDF with pdfkit Helvetica standard fonts", async () => {
    const { tenant, rfqId } = await approveSampleQuote("idem-pdf-fonts");
    const pdf = await renderApprovedQuotePdf(tenant, rfqId, "idem-pdf-fonts-export");
    const latin1 = pdf.buffer.toString("latin1");

    expect(pdf.buffer.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.buffer.byteLength).toBeGreaterThan(500);
    expect(latin1).toContain("/BaseFont /Helvetica");
    expect(latin1).toContain("/BaseFont /Helvetica-Bold");
    expect(latin1).toContain("(react-pdf)");
    expect(latin1.startsWith("%PDF-1.4\n1 0 obj")).toBe(false);
  });
});
