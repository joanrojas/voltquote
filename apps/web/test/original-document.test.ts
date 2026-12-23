import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as sourceRoute } from "../../../app/api/rfqs/[id]/source/route";
import { readRfqSources } from "../src/lib/inbound/rfq-sources";
import { originalDocumentFromFiles } from "../src/lib/original-document";
import { createInboundRfq, getRfqSourceFile } from "../src/lib/quote-service";
import { persistStore } from "../src/lib/store";
import { resetAll, sandboxTenant } from "./helpers";

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("foto inbound")]);
const inbound = { allowDocument: false };
const EMAIL_TEXT = "3 pastillas QO de 20";

function pdf(content: string, options: { pages?: number; extra?: string } = {}): Buffer {
  const pages = options.pages ?? 1;
  const stream = Buffer.from(content, "latin1");
  const pageIds = Array.from({ length: pages }, (_, idx) => 10 + idx);
  const head = [
    "%PDF-1.4\n",
    `1 0 obj << /Type /Catalog /Pages 2 0 R ${options.extra ?? ""} >> endobj\n`,
    `2 0 obj << /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages} >> endobj\n`,
    ...pageIds.map(
      (id) => `${id} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >> endobj\n`,
    ),
    `4 0 obj << /Length ${stream.length} >> stream\n`,
  ].join("");
  return Buffer.concat([
    Buffer.from(head, "latin1"),
    stream,
    Buffer.from("\nendstream\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF\n", "latin1"),
  ]);
}

function textPage(rows: string[]): string {
  return `BT /F1 12 Tf ${rows.map((row, idx) => `1 0 0 1 72 ${720 - idx * 20} Tm (${row}) Tj`).join(" ")} ET`;
}

const SAFE_PDF = pdf(textPage(["3 pastillas QO de 20"]));
const ACTIVE_PDF = pdf(textPage(["3 pastillas QO de 20"]), {
  extra: "/OpenAction << /S /JavaScript /JS (app.alert(1)) >>",
});
const ENCRYPTED_PDF = Buffer.from(
  SAFE_PDF.toString("latin1").replace("/Root 1 0 R", "/Root 1 0 R /Encrypt 9 0 R"),
  "latin1",
);
const CSV = {
  name: "lista.csv",
  mime: "text/csv",
  buffer: Buffer.from("Cantidad,U.M.,Descripción\n3,PZA,Pastilla QO 1P 20A\n"),
};

beforeEach(() => {
  resetAll();
  delete process.env.MALWARE_SCAN_URL;
  delete process.env.MALWARE_SCAN_KEY;
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.MALWARE_SCAN_URL;
  delete process.env.MALWARE_SCAN_KEY;
});

describe("original document magic bytes", () => {
  it("never falls back to declared MIME or extension when magic bytes do not match", () => {
    const spoofed = {
      name: "lista.pdf",
      mime: "application/pdf",
      buffer: Buffer.from("<html>no es un pdf</html>"),
    };
    expect(originalDocumentFromFiles([spoofed])).toBeNull();
    expect(
      originalDocumentFromFiles([{ name: "foto.jpg", mime: "image/jpeg", buffer: Buffer.from("GIF89a") }]),
    ).toBeNull();
  });

  it("does not persist a magic-byte mismatch beside email text and names the file", async () => {
    const tenant = await sandboxTenant();
    const created = await createInboundRfq(
      tenant,
      {
        pasted_text: EMAIL_TEXT,
        files: [{ name: "lista.pdf", mime: "application/pdf", buffer: Buffer.from("<script>alert(1)</script>") }],
      },
      "orig-magic-mismatch",
      "EMAIL",
    );
    expect(created.rfq_lines.length).toBeGreaterThan(0);
    expect(created.source_preview.warnings?.join("\n")).toContain("lista.pdf");
    expect(created.source_preview.warnings?.join("\n")).toMatch(/no se guardó como original|no coincide/);
    await expect(getRfqSourceFile(tenant, created.rfq.id)).rejects.toMatchObject({ status: 404 });
  });
});

describe("unsafe PDF beside email text or CSV", () => {
  it("omits an active PDF attached with email text and names it in warnings", async () => {
    const sources = await readRfqSources(
      {
        pasted_text: EMAIL_TEXT,
        files: [{ name: "activo.pdf", mime: "application/pdf", buffer: ACTIVE_PDF }],
      },
      inbound,
    );
    expect(sources.original_document).toBeNull();
    expect(sources.preview.warnings?.join("\n")).toContain("activo.pdf");
    expect(sources.preview.warnings?.join("\n")).toMatch(/scripts|original/);

    const tenant = await sandboxTenant();
    const created = await createInboundRfq(
      tenant,
      {
        pasted_text: EMAIL_TEXT,
        files: [{ name: "activo.pdf", mime: "application/pdf", buffer: ACTIVE_PDF }],
      },
      "orig-active-pdf",
      "EMAIL",
    );
    await expect(getRfqSourceFile(tenant, created.rfq.id)).rejects.toMatchObject({ status: 404 });
  });

  it("omits an encrypted PDF attached with a CSV and names it in warnings", async () => {
    const sources = await readRfqSources(
      {
        files: [CSV, { name: "clave.pdf", mime: "application/pdf", buffer: ENCRYPTED_PDF }],
      },
      inbound,
    );
    expect(sources.lines).toHaveLength(1);
    expect(sources.original_document).toBeNull();
    expect(sources.preview.warnings?.join("\n")).toContain("clave.pdf");
    expect(sources.preview.warnings?.join("\n")).toMatch(/contraseña|original/);
  });

  it("still stores a safe 1-page PDF beside email text", async () => {
    const sources = await readRfqSources(
      {
        pasted_text: EMAIL_TEXT,
        files: [{ name: "lista.pdf", mime: "application/pdf", buffer: SAFE_PDF }],
      },
      inbound,
    );
    expect(sources.original_document?.mime).toBe("application/pdf");
    expect(sources.original_document?.buffer.equals(SAFE_PDF)).toBe(true);
  });
});

describe("MALWARE_SCAN_URL on original_document", () => {
  it("scans original photo bytes that intake did not read as a spreadsheet", async () => {
    process.env.MALWARE_SCAN_URL = "https://scan.example.test";
    const scanned: Buffer[] = [];
    vi.stubGlobal("fetch", async (_url: URL, init: RequestInit) => {
      scanned.push(Buffer.from(init.body as Uint8Array));
      return Response.json({ clean: true });
    });

    const tenant = await sandboxTenant();
    const created = await createInboundRfq(
      tenant,
      {
        pasted_text: EMAIL_TEXT,
        files: [{ name: "foto.jpg", mime: "image/jpeg", buffer: JPEG }],
      },
      "orig-scan-photo",
      "WHATSAPP",
    );
    expect(scanned.some((body) => body.equals(JPEG))).toBe(true);
    const stored = await getRfqSourceFile(tenant, created.rfq.id);
    expect(stored.content.equals(JPEG)).toBe(true);
  });

  it("does not persist an original the antivirus rejects and names the file", async () => {
    process.env.MALWARE_SCAN_URL = "https://scan.example.test";
    vi.stubGlobal("fetch", async () => Response.json({ clean: false }));

    const tenant = await sandboxTenant();
    const created = await createInboundRfq(
      tenant,
      {
        pasted_text: EMAIL_TEXT,
        files: [{ name: "foto.jpg", mime: "image/jpeg", buffer: JPEG }],
      },
      "orig-scan-reject",
      "EMAIL",
    );
    expect(created.source_preview.warnings?.join("\n")).toContain("foto.jpg");
    await expect(getRfqSourceFile(tenant, created.rfq.id)).rejects.toMatchObject({ status: 404 });
  });

  it("fails closed when the malware scanner does not answer", async () => {
    process.env.MALWARE_SCAN_URL = "https://scan.example.test";
    vi.stubGlobal("fetch", async () => {
      throw new Error("down");
    });
    await expect(
      createInboundRfq(
        await sandboxTenant(),
        {
          pasted_text: EMAIL_TEXT,
          files: [{ name: "foto.jpg", mime: "image/jpeg", buffer: JPEG }],
        },
        "orig-scan-down",
        "EMAIL",
      ),
    ).rejects.toMatchObject({ status: 503, code: "SCAN_UNAVAILABLE" });
  });
});

describe("GET /api/rfqs/[id]/source refuses stored unsafe originals", () => {
  async function storeThenOverwrite(content: Buffer, mime: string, file_name: string) {
    const tenant = await sandboxTenant();
    const created = await createInboundRfq(
      tenant,
      {
        pasted_text: EMAIL_TEXT,
        files: [{ name: "foto.jpg", mime: "image/jpeg", buffer: JPEG, text: EMAIL_TEXT }],
      },
      `orig-serve-${file_name}`,
      "WHATSAPP",
    );
    await persistStore(tenant.distributor_id, {
      rfq_id: created.rfq.id,
      file_name,
      mime,
      content,
    });
    return { tenant, id: created.rfq.id };
  }

  it("refuses a stored magic-byte mismatch instead of serving it inline", async () => {
    const { id } = await storeThenOverwrite(Buffer.from("<html>no</html>"), "application/pdf", "lista.pdf");
    const response = await sourceRoute(new Request(`http://voltquote.local/api/rfqs/${id}/source`), {
      params: Promise.resolve({ id }),
    });
    expect(response.status).toBe(422);
    expect(response.headers.get("content-disposition") ?? "").not.toMatch(/inline/);
    const body = (await response.json()) as { error?: { message?: string } };
    expect(body.error?.message).toMatch(/no se puede mostrar|revisión de seguridad/);
  });

  it("refuses a stored active PDF instead of serving it inline", async () => {
    const { tenant, id } = await storeThenOverwrite(ACTIVE_PDF, "application/pdf", "activo.pdf");
    await expect(getRfqSourceFile(tenant, id)).rejects.toMatchObject({ status: 422, code: "FILE_REJECTED" });
    const response = await sourceRoute(new Request(`http://voltquote.local/api/rfqs/${id}/source`), {
      params: Promise.resolve({ id }),
    });
    expect(response.status).toBe(422);
  });
});
