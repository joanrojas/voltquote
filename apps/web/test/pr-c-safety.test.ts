import { beforeEach, describe, expect, it } from "vitest";
import {
  approveQuote,
  bulkApproveGreen,
  createRfq,
  detectRequestedBusbarFamilies,
  getWorkspace,
  patchQuoteLine,
  searchCatalog,
} from "../src/lib/quote-service";
import { NOM_EQUIVALENT_DISCLAIMER } from "../src/lib/approval-gates";
import { ApiError } from "../src/lib/errors";
import { pinAttemptKey, pinFailureCount, resetPinRateLimit } from "../src/lib/pin-rate-limit";
import { recommendedValidUntil } from "../src/lib/pricing-bridge";
import { UNSUPPORTED_RFQ_UPLOAD_MESSAGE } from "../src/lib/upload-limits";
import { partitionExceptionReview } from "../src/lib/exception-review";
import { inflateSync } from "node:zlib";
import { renderApprovedQuotePdf } from "../src/lib/pdf/render-quote-pdf";

function inflatedPdfText(buffer: Buffer): string {
  const raw = buffer.toString("latin1");
  const chunks = [raw];
  const streamRe = /stream\r?\n([\s\S]*?)endstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRe.exec(raw))) {
    try {
      chunks.push(inflateSync(Buffer.from(match[1] ?? "", "latin1")).toString("latin1"));
    } catch {
      // react-pdf streams that are not raw deflate stay in the latin1 fallback
    }
  }
  return chunks
    .join("\n")
    .replace(/<([0-9A-Fa-f]+)>/g, (_, hex: string) => Buffer.from(hex, "hex").toString("latin1"));
}
import { resetAll, sandboxTenant } from "./helpers";

async function clearQuoteForApproval(
  tenant: Awaited<ReturnType<typeof sandboxTenant>>,
  rfqId: string,
) {
  let workspace = await getWorkspace(tenant, rfqId);
  for (const line of workspace.quote_lines) {
    if (line.status_override !== "ACTIVE") continue;
    if (line.flags.includes("UOM_CONVERTED") && !line.uom_confirmed_by_user_id) {
      await patchQuoteLine(tenant, rfqId, line.id, {
        expected_quote_version: workspace.quote.version,
        confirm_uom: true,
      });
      workspace = await getWorkspace(tenant, rfqId);
    }
    const current = workspace.quote_lines.find((entry) => entry.id === line.id)!;
    if (current.flags.includes("STALE_COPPER") && !current.copper_price_confirmed_at) {
      await patchQuoteLine(tenant, rfqId, current.id, {
        expected_quote_version: workspace.quote.version,
        confirm_stale_copper: true,
      });
      workspace = await getWorkspace(tenant, rfqId);
    }
    const again = workspace.quote_lines.find((entry) => entry.id === line.id)!;
    if (
      (again.match_type === "EQUIVALENT" || again.nom_disclaimer_required) &&
      !again.equivalent_confirmed_by_user_id
    ) {
      await patchQuoteLine(tenant, rfqId, again.id, {
        expected_quote_version: workspace.quote.version,
        confirm_equivalent_nom_disclaimer: true,
      });
      workspace = await getWorkspace(tenant, rfqId);
    }
    const latest = workspace.quote_lines.find((entry) => entry.id === line.id)!;
    if (latest.flags.includes("BELOW_MARGIN_FLOOR") && !latest.margin_approved_by_user_id) {
      await patchQuoteLine(tenant, rfqId, latest.id, {
        expected_quote_version: workspace.quote.version,
        margin_override: {
          reason_code: "COMPETITOR_MATCH",
          supervisor_pin: TEST_SUPERVISOR_PIN,
        },
      });
      workspace = await getWorkspace(tenant, rfqId);
    }
    const ready = workspace.quote_lines.find((entry) => entry.id === line.id)!;
    if (ready.traffic_light === "RED") {
      await patchQuoteLine(tenant, rfqId, ready.id, {
        expected_quote_version: workspace.quote.version,
        status_override: "POR_COTIZAR",
      });
      workspace = await getWorkspace(tenant, rfqId);
    }
  }
  return getWorkspace(tenant, rfqId);
}

const TEST_SUPERVISOR_PIN = `pin-${crypto.randomUUID()}`;

describe("PR C safety, clock, PIN, uploads, and exception review", () => {
  beforeEach(() => {
    resetAll();
    process.env.VOLTQUOTE_SUPERVISOR_PIN = TEST_SUPERVISOR_PIN;
  });

  it("returns 503 PIN_NOT_CONFIGURED without recording a failed attempt", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { golden_rfq_id: "GOLD-TRAP-16" }, "idem-pin-unset");
    const floorLine = created.quote_lines.find((line) => line.flags.includes("BELOW_MARGIN_FLOOR"));
    expect(floorLine).toBeTruthy();
    delete process.env.VOLTQUOTE_SUPERVISOR_PIN;
    const key = pinAttemptKey(tenant.distributor_id, tenant.client_ip);
    await expect(
      patchQuoteLine(tenant, created.rfq.id, floorLine!.id, {
        expected_quote_version: created.quote.version,
        margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: "0000" },
      }),
    ).rejects.toMatchObject({
      status: 503,
      code: "PIN_NOT_CONFIGURED",
      message: "El PIN de supervisor no está configurado en este entorno",
    } satisfies Partial<ApiError>);
    expect(pinFailureCount(key)).toBe(0);
    resetPinRateLimit();
  });

  it("rejects fake PDF, fake image, and .xls uploads with 415 and no placeholder line", async () => {
    const tenant = await sandboxTenant();
    for (const name of ["lista.pdf", "foto.jpg", "scan.png", "legacy.xls"]) {
      await expect(
        createRfq(
          tenant,
          {
            files: [{ name, mime: "application/octet-stream", buffer: Buffer.from("fake") }],
          },
          `idem-upload-${name}`,
        ),
      ).rejects.toMatchObject({
        status: 415,
        code: "UNSUPPORTED_MEDIA_TYPE",
        message: name.endsWith(".xls")
          ? UNSUPPORTED_RFQ_UPLOAD_MESSAGE
          : "El contenido del archivo no coincide con su extensión. Sube una foto JPG, PNG o WEBP, o un PDF de 1 página.",
      } satisfies Partial<ApiError>);
    }
  });

  it("blocks unmatched and two-step QO to QP manual swaps", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: "3 pastillas QO de 20", customer_erp_id: "CLI-0482" }, "idem-mount-qo");
    const line = created.quote_lines[0]!;
    expect(line.sku?.busbar_family).toBe("QO");

    await expect(
      patchQuoteLine(tenant, created.rfq.id, line.id, {
        expected_quote_version: created.quote.version,
        matched_sku_id: "Q120",
        match_type: "MANUAL",
      }),
    ).rejects.toMatchObject({ status: 422, code: "MOUNT_INCOMPATIBLE" });

    const sameFamily = await searchCatalog(tenant, "QO 1P 15A");
    const qoAlt = sameFamily.find((hit) => hit.busbar_family === "QO" && hit.erp_sku_id !== line.matched_sku_id);
    expect(qoAlt).toBeTruthy();
    const stepped = await patchQuoteLine(tenant, created.rfq.id, line.id, {
      expected_quote_version: created.quote.version,
      matched_sku_id: qoAlt!.erp_sku_id,
      match_type: "MANUAL",
    });
    await expect(
      patchQuoteLine(tenant, created.rfq.id, line.id, {
        expected_quote_version: stepped.quote_version,
        matched_sku_id: "Q120",
        match_type: "MANUAL",
      }),
    ).rejects.toMatchObject({ status: 422, code: "MOUNT_INCOMPATIBLE" });

    const unmatched = await createRfq(
      tenant,
      { pasted_text: "xyzzy partida sin catalogo QO 20A tablero", customer_erp_id: "CLI-0482" },
      "idem-mount-unmatched",
    );
    const unmatchedLine = unmatched.quote_lines[0]!;
    await expect(
      patchQuoteLine(tenant, unmatched.rfq.id, unmatchedLine.id, {
        expected_quote_version: unmatched.quote.version,
        matched_sku_id: "Q120",
        match_type: "MANUAL",
      }),
    ).rejects.toMatchObject({ status: 422, code: "MOUNT_INCOMPATIBLE" });
  });

  it("requires the NOM-001-SEDE disclaimer on cross-brand MANUAL swaps", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "100 metros del cable 12 negro THW Condumex rollo 100m", customer_erp_id: "CLI-0482" },
      "idem-nom-manual",
    );
    const line = created.quote_lines[0]!;
    const hits = await searchCatalog(tenant, "THW 12 negro Viakon");
    const viakon = hits.find((hit) => /VIAKON/i.test(hit.canonical_brand) || /VIAKON/i.test(hit.brand_raw));
    expect(viakon).toBeTruthy();
    const swapped = await patchQuoteLine(tenant, created.rfq.id, line.id, {
      expected_quote_version: created.quote.version,
      matched_sku_id: viakon!.erp_sku_id,
      match_type: "MANUAL",
    });
    expect(swapped.updated_line.match_type).toBe("MANUAL");
    expect(swapped.updated_line.nom_disclaimer_required).toBe(true);
    expect(swapped.approval_gates.find((gate) => gate.code === "UNCONFIRMED_EQUIVALENT")?.blocked).toBe(true);

    const confirmed = await patchQuoteLine(tenant, created.rfq.id, line.id, {
      expected_quote_version: swapped.quote_version,
      confirm_equivalent_nom_disclaimer: true,
    });
    expect(confirmed.updated_line.equivalent_confirmed_by_user_id).toBeTruthy();
    expect(confirmed.approval_gates.find((gate) => gate.code === "UNCONFIRMED_EQUIVALENT")?.blocked).toBe(false);
  });

  it("does not let match_type EXACT clear NOM on a cross-brand swap or AI equivalent", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "100 metros del cable 12 negro THW Condumex rollo 100m", customer_erp_id: "CLI-0482" },
      "idem-nom-exact-bypass",
    );
    const line = created.quote_lines[0]!;
    const hits = await searchCatalog(tenant, "THW 12 negro Viakon");
    const viakon = hits.find((hit) => /VIAKON/i.test(hit.canonical_brand) || /VIAKON/i.test(hit.brand_raw));
    expect(viakon).toBeTruthy();
    const swapped = await patchQuoteLine(tenant, created.rfq.id, line.id, {
      expected_quote_version: created.quote.version,
      matched_sku_id: viakon!.erp_sku_id,
      match_type: "EXACT",
    });
    expect(swapped.updated_line.match_type).not.toBe("EXACT");
    expect(swapped.updated_line.nom_disclaimer_required).toBe(true);
    expect(swapped.approval_gates.find((gate) => gate.code === "UNCONFIRMED_EQUIVALENT")?.blocked).toBe(true);

    const equivalentSource = await createRfq(
      tenant,
      { pasted_text: "3 pastillas QO de 20", customer_erp_id: "CLI-0482" },
      "idem-nom-eq-source",
    );
    const sourceLine = equivalentSource.quote_lines[0]!;
    const alt = sourceLine.candidate_alternatives.find((candidate) => candidate.erp_sku_id !== sourceLine.matched_sku_id);
    expect(alt).toBeTruthy();
    const asEquivalent = await patchQuoteLine(tenant, equivalentSource.rfq.id, sourceLine.id, {
      expected_quote_version: equivalentSource.quote.version,
      matched_sku_id: alt!.erp_sku_id,
      match_type: "EQUIVALENT",
    });
    expect(asEquivalent.updated_line.match_type).toBe("EQUIVALENT");
    const downgraded = await patchQuoteLine(tenant, equivalentSource.rfq.id, sourceLine.id, {
      expected_quote_version: asEquivalent.quote_version,
      match_type: "EXACT",
    });
    expect(downgraded.updated_line.match_type).toBe("EQUIVALENT");
    expect(downgraded.updated_line.nom_disclaimer_required).toBe(true);
    expect(downgraded.approval_gates.find((gate) => gate.code === "UNCONFIRMED_EQUIVALENT")?.blocked).toBe(true);
  });

  it("keeps NOM_EQUIVALENT_DISCLAIMER on WhatsApp and PDF after a cross-brand MANUAL swap", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "100 metros del cable 12 negro THW Condumex rollo 100m", customer_erp_id: "CLI-0482" },
      "idem-nom-export",
    );
    const line = created.quote_lines[0]!;
    const hits = await searchCatalog(tenant, "THW 12 negro Viakon");
    const viakon = hits.find((hit) => /VIAKON/i.test(hit.canonical_brand) || /VIAKON/i.test(hit.brand_raw));
    expect(viakon).toBeTruthy();
    await patchQuoteLine(tenant, created.rfq.id, line.id, {
      expected_quote_version: created.quote.version,
      matched_sku_id: viakon!.erp_sku_id,
      match_type: "MANUAL",
    });
    const ready = await clearQuoteForApproval(tenant, created.rfq.id);
    expect(ready.totals.has_equivalent_lines).toBe(true);
    const approved = await approveQuote(tenant, created.rfq.id, ready.quote.version, "idem-nom-export-approve");
    expect(approved.whatsapp_summary).toContain(NOM_EQUIVALENT_DISCLAIMER);
    const pdf = await renderApprovedQuotePdf(tenant, created.rfq.id, "idem-nom-export-pdf");
    expect(pdf.buffer.subarray(0, 4).toString()).toBe("%PDF");
    expect(pdf.whatsapp_summary).toContain(NOM_EQUIVALENT_DISCLAIMER);
    expect(inflatedPdfText(pdf.buffer)).toContain("NOM-001-SEDE");
  });

  it("detects compact breaker codes without brand names", () => {
    expect(detectRequestedBusbarFamilies("QO120")).toContain("QO");
    expect(detectRequestedBusbarFamilies("QOB120")).toContain("QO");
    expect(detectRequestedBusbarFamilies("SH201-C20")).toContain("DIN");
    expect(detectRequestedBusbarFamilies("BR120")).toContain("BR");
    expect(detectRequestedBusbarFamilies("Q120")).toContain("QP");
  });

  it("decrements exception counters after confirmations and bulk-approves greens", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "100 metros del cable 12 negro THW Condumex rollo 100m", customer_erp_id: "CLI-0482" },
      "idem-exception-react",
    );
    const before = partitionExceptionReview(created.quote_lines);
    const yellow = created.quote_lines.find((line) => line.flags.includes("UOM_CONVERTED"));
    expect(yellow).toBeTruthy();
    expect(before.exceptions.some((line) => line.id === yellow!.id)).toBe(true);

    let version = created.quote.version;
    if (yellow!.flags.includes("UOM_CONVERTED")) {
      const patched = await patchQuoteLine(tenant, created.rfq.id, yellow!.id, {
        expected_quote_version: version,
        confirm_uom: true,
      });
      version = patched.quote_version;
    }
    if (yellow!.flags.includes("STALE_COPPER") || created.quote_lines[0]!.flags.includes("STALE_COPPER")) {
      const workspace = await getWorkspace(tenant, created.rfq.id);
      const current = workspace.quote_lines[0]!;
      if (current.flags.includes("STALE_COPPER") && !current.copper_price_confirmed_at) {
        const patched = await patchQuoteLine(tenant, created.rfq.id, current.id, {
          expected_quote_version: workspace.quote.version,
          confirm_stale_copper: true,
        });
        version = patched.quote_version;
      }
    }
    const after = await getWorkspace(tenant, created.rfq.id);
    const afterReview = partitionExceptionReview(after.quote_lines);
    expect(afterReview.exceptions.length).toBeLessThan(before.exceptions.length);

    if (after.quote_lines.some((line) => line.traffic_light === "GREEN" && line.status_override === "ACTIVE")) {
      const bulk = await bulkApproveGreen(tenant, created.rfq.id, after.quote.version);
      expect(bulk.quote_lines.some((line) => line.green_confirmed_by_user_id)).toBe(true);
      await expect(bulkApproveGreen(tenant, created.rfq.id, bulk.quote.version)).rejects.toMatchObject({
        status: 422,
        code: "NO_GREEN_LINES",
      });
    }
    void version;
  });

  it("sets valid_until from the real clock so it is never before issuedAt", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: "3 pastillas QO 1P 20A", customer_erp_id: "CLI-0482" }, "idem-clock");
    const today = new Date().toISOString().slice(0, 10);
    expect(created.quote.valid_until >= today).toBe(true);
    expect(created.quote.valid_until).toBe(recommendedValidUntil(false, new Date()));

    let version = created.quote.version;
    for (const line of created.quote_lines) {
      if (line.flags.includes("UOM_CONVERTED")) {
        version = (
          await patchQuoteLine(tenant, created.rfq.id, line.id, {
            expected_quote_version: version,
            confirm_uom: true,
          })
        ).quote_version;
      }
      if (line.traffic_light === "RED") {
        version = (
          await patchQuoteLine(tenant, created.rfq.id, line.id, {
            expected_quote_version: version,
            status_override: "POR_COTIZAR",
          })
        ).quote_version;
      }
    }
    const ready = await getWorkspace(tenant, created.rfq.id);
    const { approveQuote } = await import("../src/lib/quote-service");
    const approved = await approveQuote(tenant, created.rfq.id, ready.quote.version, "idem-clock-approve");
    const pdf = await renderApprovedQuotePdf(tenant, created.rfq.id, "idem-clock-pdf");
    expect(pdf.buffer.subarray(0, 4).toString()).toBe("%PDF");
    expect(approved.quote.valid_until >= today).toBe(true);
  });
});
