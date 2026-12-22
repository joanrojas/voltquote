import { deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { POST as createRfqRoute } from "../../../app/api/rfqs/route";
import { GET as sourceRoute } from "../../../app/api/rfqs/[id]/source/route";
import { readDocumentIntake } from "../src/lib/inbound/document-intake";
import { inspectPdf } from "../src/lib/inbound/pdf-document";
import {
  ConfiguredDocumentVisionExtractor,
  parseExtractedDocument,
  setDocumentVisionExtractor,
  type ExtractedDocumentLine,
} from "../src/lib/inbound/vision-extractor";
import {
  approveQuote,
  bulkApproveGreen,
  createRfq,
  getRfqSourceFile,
  getWorkspace,
  patchQuoteLine,
  repriceQuote,
} from "../src/lib/quote-service";
import { getStore } from "../src/lib/store";
import { MAX_UPLOAD_BYTES } from "../src/lib/upload-limits";
import { resetAll, sandboxTenant, tenantB } from "./helpers";

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("foto de prueba")]);
const VISION_ENV = [
  "VISION_API_URL",
  "VISION_API_KEY",
  "VISION_MODEL",
  "OPENAI_VISION_URL",
  "OPENAI_API_KEY",
  "MALWARE_SCAN_URL",
  "MALWARE_SCAN_KEY",
];

function pdf(content: string, options: { pages?: number; extra?: string; deflate?: boolean } = {}): Buffer {
  const pages = options.pages ?? 1;
  const stream = options.deflate ? deflateSync(Buffer.from(content, "latin1")) : Buffer.from(content, "latin1");
  const pageIds = Array.from({ length: pages }, (_, idx) => 10 + idx);
  const head = [
    "%PDF-1.4\n",
    `1 0 obj << /Type /Catalog /Pages 2 0 R ${options.extra ?? ""} >> endobj\n`,
    `2 0 obj << /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages} >> endobj\n`,
    ...pageIds.map(
      (id) => `${id} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >> endobj\n`,
    ),
    `4 0 obj << ${options.deflate ? "/Filter /FlateDecode " : ""}/Length ${stream.length} >> stream\n`,
  ].join("");
  return Buffer.concat([
    Buffer.from(head, "latin1"),
    stream,
    Buffer.from("\nendstream\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF\n", "latin1"),
  ]);
}

function textPage(rows: string[], prefix = ""): string {
  return `BT /F1 12 Tf ${prefix} ${rows
    .map((row, idx) => `1 0 0 1 72 ${720 - idx * 20} Tm (${row}) Tj`)
    .join(" ")} ET`;
}

function line(patch: Partial<ExtractedDocumentLine> & { rawLine: string }): ExtractedDocumentLine {
  return { description: patch.rawLine, quantity: null, unit: null, confidence: 0.98, region: null, ...patch };
}

function stubVision(lines: ExtractedDocumentLine[]) {
  const extract = vi.fn(async () => lines);
  setDocumentVisionExtractor({ extract });
  return extract;
}

const photo = (buffer: Buffer = JPEG, name = "lista.jpg") => ({
  files: [{ name, mime: "image/jpeg", buffer }],
  customer_erp_id: "CLI-0482",
});

const savedEnv = new Map<string, string | undefined>();

beforeEach(() => {
  resetAll();
  for (const key of VISION_ENV) {
    savedEnv.set(key, process.env[key]);
    delete process.env[key];
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDocumentVisionExtractor(null);
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("vision extractor contract", () => {
  it("keeps text and structure only: a price from the model is dropped", () => {
    const parsed = parseExtractedDocument({
      lines: [{ ...line({ rawLine: "3 pastillas QO 20", quantity: 3 }), price: 99.5, total: 298.5 }],
      grand_total: 298.5,
    });
    expect(Object.keys(parsed[0]!).sort()).toEqual([
      "confidence",
      "description",
      "quantity",
      "rawLine",
      "region",
      "unit",
    ]);
  });

  it("treats bad numbers and regions as unknown and rejects a payload without lines", () => {
    const [parsed] = parseExtractedDocument({
      lines: [{ rawLine: "cable", description: "cable", quantity: -3, unit: 7, confidence: 4, region: [9, 9, 1, 1] }],
    });
    expect(parsed).toMatchObject({ quantity: null, unit: null, confidence: 0, region: null });
    expect(() => parseExtractedDocument({ text: "hola" })).toThrow(/No pudimos leer la lista/);
  });

  it("answers an actionable Spanish 422 without a key and does not call the network", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const tenant = await sandboxTenant();
    await expect(createRfq(tenant, photo(), "idem-no-key")).rejects.toMatchObject({
      status: 422,
      code: "EXTRACTOR_UNAVAILABLE",
      message: expect.stringContaining("Pega el texto de la lista"),
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends a Claude Messages request and reads its structured output", async () => {
    process.env.VISION_API_URL = "https://api.anthropic.com/v1/messages";
    process.env.VISION_API_KEY = "test-key";
    const output = { lines: [line({ rawLine: "3 pastillas QO 20", quantity: 3 })] };
    const fetchMock = vi.fn(async (_url: URL, _init: RequestInit) =>
      Response.json({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(output) }] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const lines = await new ConfiguredDocumentVisionExtractor().extract({ buffer: JPEG, mime: "image/jpeg" });
    expect(lines).toHaveLength(1);
    const init = fetchMock.mock.calls[0]![1];
    expect(init.headers).toMatchObject({ "x-api-key": "test-key", "anthropic-version": "2023-06-01" });
    const body = JSON.parse(String(init.body));
    expect(body.messages[0].content[0]).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data: JPEG.toString("base64") },
    });
    expect(body.output_config.format.type).toBe("json_schema");
  });

  it("refuses a truncated answer because items would be missing", async () => {
    process.env.VISION_API_URL = "https://api.anthropic.com/v1/messages";
    process.env.VISION_API_KEY = "test-key";
    const text = JSON.stringify({ lines: [line({ rawLine: "3 pastillas QO 20", quantity: 3 })] });
    vi.stubGlobal("fetch", async () =>
      Response.json({ stop_reason: "max_tokens", content: [{ type: "text", text }] }),
    );
    await expect(
      new ConfiguredDocumentVisionExtractor().extract({ buffer: JPEG, mime: "image/jpeg" }),
    ).rejects.toMatchObject({ status: 422, code: "VISION_FAILED" });
  });

  it("uses the generic gateway for any other host and maps its failures", async () => {
    process.env.VISION_API_URL = "https://vision.example.test/extract";
    process.env.VISION_API_KEY = "test-key";
    const extractor = new ConfiguredDocumentVisionExtractor();
    const input = { buffer: JPEG, mime: "image/jpeg" };
    const fetchMock = vi.fn(async (_url: URL, _init: RequestInit) =>
      Response.json({ lines: [line({ rawLine: "3 QO120", quantity: 3 })] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    expect(await extractor.extract(input)).toHaveLength(1);
    expect(fetchMock.mock.calls[0]![1].headers).toMatchObject({ Authorization: "Bearer test-key" });

    vi.stubGlobal("fetch", async () => new Response("", { status: 401 }));
    await expect(extractor.extract(input)).rejects.toMatchObject({ code: "EXTRACTOR_UNAVAILABLE" });
    vi.stubGlobal("fetch", async () => new Response("", { status: 503 }));
    await expect(extractor.extract(input)).rejects.toMatchObject({
      code: "VISION_FAILED",
      message: expect.stringContaining("Reintenta"),
    });
  });
});

describe("photo to traffic-light BOM", () => {
  it("prices a clear photo with the same engine as pasted text and keeps the original", async () => {
    const tenant = await sandboxTenant();
    stubVision([line({ rawLine: "3 pastillas QO de 20", quantity: 3, region: [100, 200, 900, 260] })]);
    const fromPhoto = await createRfq(tenant, photo(), "idem-clear");
    const fromText = await createRfq(
      tenant,
      { pasted_text: "3 pastillas QO de 20", customer_erp_id: "CLI-0482" },
      "idem-text",
    );
    expect(fromPhoto.quote_lines[0]).toMatchObject({
      requested_qty: 3,
      reading_note: null,
      traffic_light: fromText.quote_lines[0]!.traffic_light,
      matched_sku_id: fromText.quote_lines[0]!.matched_sku_id,
    });
    expect(fromPhoto.totals).toEqual(fromText.totals);
    expect(fromPhoto.source_preview).toMatchObject({
      kind: "DOCUMENT",
      mime: "image/jpeg",
      file_name: "lista.jpg",
      lines: [{ line_numbers: [1], region: [0.1, 0.2, 0.9, 0.26], doubtful: false }],
    });
    const file = await getRfqSourceFile(tenant, fromPhoto.rfq.id);
    expect(file.content.equals(JPEG)).toBe(true);
  });

  it("never leaves a doubtful line green, and blocks approval until it is confirmed", async () => {
    const tenant = await sandboxTenant();
    stubVision([line({ rawLine: "3 pastillas QO de 20", quantity: 8 })]);
    const created = await createRfq(tenant, photo(), "idem-mismatch");
    const doubtful = created.quote_lines[0]!;
    expect(doubtful.traffic_light).not.toBe("GREEN");
    expect(doubtful.reading_note).toContain("la cantidad puede ser 3 o 8");
    expect(created.approval_gates).toContainEqual(
      expect.objectContaining({ code: "UNCONFIRMED_READING", blocked: true, line_ids: [doubtful.id] }),
    );
    await expect(bulkApproveGreen(tenant, created.rfq.id, created.quote.version)).rejects.toMatchObject({
      code: "NO_GREEN_LINES",
    });
    await expect(
      approveQuote(tenant, created.rfq.id, created.quote.version, "idem-approve-doubtful"),
    ).rejects.toMatchObject({ status: 422 });

    // Repricing must not lose the pending review.
    const repriced = await repriceQuote(tenant, created.rfq.id, created.quote.version);
    expect(repriced.quote_lines[0]!.reading_note).toBe(doubtful.reading_note);

    await patchQuoteLine(tenant, created.rfq.id, doubtful.id, {
      expected_quote_version: repriced.quote.version,
      confirm_reading: true,
    });
    const confirmed = await getWorkspace(tenant, created.rfq.id);
    expect(confirmed.quote_lines[0]!.reading_confirmed_by_user_id).toBe(tenant.user.id);
    expect(confirmed.approval_gates.find((gate) => gate.code === "UNCONFIRMED_READING")?.blocked).toBe(false);
  });

  it("flags low legibility, a missing quantity and item-number columns", async () => {
    stubVision([line({ rawLine: "3 pastillas QO de 20", quantity: 3, confidence: 0.6 })]);
    const blurry = await readDocumentIntake({ name: "a.jpg", buffer: JPEG });
    expect(blurry.lines[0]!.reading_note).toContain("se lee con dificultad");

    stubVision([line({ rawLine: "pastilla QO de 20" })]);
    const missing = await readDocumentIntake({ name: "a.jpg", buffer: JPEG });
    expect(missing.lines[0]!.reading_note).toBeTruthy();

    stubVision([
      line({ rawLine: "1 pastilla QO de 20", quantity: 1 }),
      line({ rawLine: "2 pastilla QO de 30", quantity: 2 }),
    ]);
    const numbered = await readDocumentIntake({ name: "a.jpg", buffer: JPEG });
    expect(numbered.lines.every((item) => item.reading_note?.includes("puede ser de partida"))).toBe(true);
  });

  it("does not swap a QO breaker for another mount", async () => {
    const tenant = await sandboxTenant();
    stubVision([line({ rawLine: "3 pastillas QO de 20", quantity: 3, confidence: 0.5 })]);
    const created = await createRfq(tenant, photo(), "idem-mount");
    expect(created.quote_lines[0]!.sku?.busbar_family).toBe("QO");
  });

  it("creates nothing when the photo has no items", async () => {
    const tenant = await sandboxTenant();
    stubVision([]);
    await expect(createRfq(tenant, photo(), "idem-empty")).rejects.toMatchObject({ code: "NO_LINES_FOUND" });
    expect(
      [...getStore(SANDBOX_DISTRIBUTOR_ID).rfqs.values()].some((r) => r.source_preview.kind === "DOCUMENT"),
    ).toBe(false);
  });

  it("accepts one document per RFQ and replays the same idempotency key without a second reading", async () => {
    const tenant = await sandboxTenant();
    const extract = stubVision([line({ rawLine: "3 pastillas QO de 20", quantity: 3 })]);
    await expect(
      createRfq(tenant, { ...photo(), pasted_text: "5 contactos" }, "idem-mixed"),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("una sola foto o PDF") });
    const first = await createRfq(tenant, photo(), "idem-replay");
    const second = await createRfq(tenant, photo(), "idem-replay");
    expect(second.rfq.id).toBe(first.rfq.id);
    expect(extract).toHaveBeenCalledTimes(1);
  });
});

describe("upload boundary", () => {
  it("enforces 5 MB without Content-Length and with a false one, before any reading", async () => {
    const extract = stubVision([]);
    const oversized = (headers: Record<string, string>) =>
      new Request("http://voltquote.local/api/rfqs", {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID(), "content-type": "multipart/form-data; boundary=x", ...headers },
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(MAX_UPLOAD_BYTES + 1));
            controller.close();
          },
        }),
        duplex: "half",
      } as RequestInit);
    expect((await createRfqRoute(oversized({}))).status).toBe(413);
    expect((await createRfqRoute(oversized({ "content-length": "10" }))).status).toBe(413);
    await expect(
      readDocumentIntake({ name: "a.jpg", buffer: Buffer.concat([JPEG, Buffer.alloc(MAX_UPLOAD_BYTES)]) }),
    ).rejects.toMatchObject({ status: 413 });
    expect(extract).not.toHaveBeenCalled();
  });

  it("takes a photo through the HTTP route and serves the original back", async () => {
    stubVision([line({ rawLine: "3 pastillas QO de 20", quantity: 3 })]);
    const form = new FormData();
    form.append("files", new File([new Uint8Array(JPEG)], "lista.jpg", { type: "image/jpeg" }));
    form.append("customer_unassigned", "true");
    const created = await createRfqRoute(
      new Request("http://voltquote.local/api/rfqs", {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: form,
      }),
    );
    expect(created.status).toBe(201);
    const { rfq } = (await created.json()) as { rfq: { id: string } };
    const get = (id: string) =>
      sourceRoute(new Request(`http://voltquote.local/api/rfqs/${id}/source`), { params: Promise.resolve({ id }) });
    const source = await get(rfq.id);
    expect(source.status).toBe(200);
    expect(source.headers.get("content-type")).toBe("image/jpeg");
    expect(source.headers.get("x-content-type-options")).toBe("nosniff");
    expect(source.headers.get("cache-control")).toContain("no-store");
    expect(Buffer.from(await source.arrayBuffer()).equals(JPEG)).toBe(true);
    expect((await get("../../etc")).status).toBe(400);
    expect((await get(crypto.randomUUID())).status).toBe(404);
  });

  it("hides the original from another tenant", async () => {
    const tenant = await sandboxTenant();
    stubVision([line({ rawLine: "3 pastillas QO de 20", quantity: 3 })]);
    const created = await createRfq(tenant, photo(), "idem-tenant");
    await expect(getRfqSourceFile(tenantB(), created.rfq.id)).rejects.toMatchObject({ status: 404 });
  });

  it("rejects content that does not match the extension", async () => {
    await expect(readDocumentIntake({ name: "lista.png", buffer: JPEG })).rejects.toMatchObject({ status: 415 });
    await expect(
      readDocumentIntake({ name: "lista.jpg", buffer: Buffer.from("<script>") }),
    ).rejects.toMatchObject({ status: 415 });
  });

  it("fails closed when the configured malware scanner rejects or does not answer", async () => {
    const extract = stubVision([line({ rawLine: "3 pastillas QO de 20", quantity: 3 })]);
    process.env.MALWARE_SCAN_URL = "https://scan.example.test";
    vi.stubGlobal("fetch", async () => Response.json({ clean: false }));
    await expect(readDocumentIntake({ name: "a.jpg", buffer: JPEG })).rejects.toMatchObject({ code: "FILE_REJECTED" });
    vi.stubGlobal("fetch", async () => new Response("", { status: 500 }));
    await expect(readDocumentIntake({ name: "a.jpg", buffer: JPEG })).rejects.toMatchObject({
      status: 503,
      code: "SCAN_UNAVAILABLE",
    });
    expect(extract).not.toHaveBeenCalled();
    vi.stubGlobal("fetch", async () => Response.json({ clean: true }));
    expect((await readDocumentIntake({ name: "a.jpg", buffer: JPEG })).lines).toHaveLength(1);
  });
});

describe("malware scanner endpoint", () => {
  it("requires HTTPS and sends no empty Authorization header", async () => {
    stubVision([line({ rawLine: "3 pastillas QO de 20", quantity: 3 })]);
    const fetchMock = vi.fn(async (_url: URL, _init: RequestInit) => Response.json({ clean: true }));
    vi.stubGlobal("fetch", fetchMock);
    const file = { name: "a.jpg", buffer: JPEG };
    for (const url of ["http://scan.example.test", "file:///tmp/scan", "no es una url"]) {
      process.env.MALWARE_SCAN_URL = url;
      await expect(readDocumentIntake(file)).rejects.toMatchObject({ status: 503, code: "SCAN_UNAVAILABLE" });
    }
    expect(fetchMock).not.toHaveBeenCalled();

    process.env.MALWARE_SCAN_URL = "https://scan.example.test";
    await readDocumentIntake(file);
    expect(fetchMock.mock.calls[0]![1].headers).not.toHaveProperty("Authorization");
    process.env.MALWARE_SCAN_KEY = "test-key";
    await readDocumentIntake(file);
    expect(fetchMock.mock.calls[1]![1].headers).toMatchObject({ Authorization: "Bearer test-key" });
  });
});

describe("hostile PDF structure", () => {
  const list = textPage(["3 pastillas QO de 20"]);
  const script = "<< /Type /Action /S /JavaScript /JS (app.alert(1)) >>";
  /** Adds raw objects before the page tree of an otherwise valid 1-page list. */
  const withObjects = (objects: string, base = pdf(list)) =>
    Buffer.from(base.toString("latin1").replace("%PDF-1.4\n", `%PDF-1.4\n${objects}\n`), "latin1");
  const flate = (id: number, data: Buffer, dict = "") =>
    `${id} 0 obj << ${dict} /Filter /FlateDecode /Length ${data.length} >> stream\n${data.toString("latin1")}\nendstream\nendobj`;

  it("rejects a compressed bomb with 413 and stores nothing", async () => {
    const extract = stubVision([line({ rawLine: "3 pastillas QO de 20", quantity: 3 })]);
    const bomb = deflateSync(Buffer.alloc(MAX_UPLOAD_BYTES + 1, 32));
    const tenant = await sandboxTenant();
    const bombs = [
      pdf(" ".repeat(MAX_UPLOAD_BYTES + 1), { deflate: true }),
      // An unreadable or hidden-text stream first must not skip the check.
      withObjects(`${flate(30, Buffer.from("no es deflate"))}\n${flate(31, bomb)}`),
      withObjects(flate(31, bomb), pdf(textPage(["3 pastillas QO de 20"], "3 Tr"))),
      // Same filter with an escaped name.
      withObjects(flate(31, bomb).replace("/FlateDecode", "/Fl#61teDecode")),
    ];
    for (const [idx, buffer] of bombs.entries()) {
      await expect(createRfq(tenant, photo(buffer, "lista.pdf"), `idem-bomb-${idx}`)).rejects.toMatchObject({
        status: 413,
        code: "PAYLOAD_TOO_LARGE",
      });
    }
    expect(extract).not.toHaveBeenCalled();
    expect(
      [...getStore(SANDBOX_DISTRIBUTOR_ID).rfqs.values()].some((r) => r.source_preview.kind === "DOCUMENT"),
    ).toBe(false);
  });

  it("still sends a stream in another encoding to the visual reader", async () => {
    const extract = stubVision([line({ rawLine: "3 pastillas QO de 20", quantity: 3 })]);
    await readDocumentIntake({
      name: "a.pdf",
      buffer: withObjects(flate(30, Buffer.from("Gar8O~>"), "/DecodeParms null")),
    });
    expect(extract).toHaveBeenCalledTimes(1);
  });

  it("does not let the word stream in a string or comment hide later objects", () => {
    for (const decoy of [
      "20 0 obj << /Title (stream) >> endobj",
      "20 0 obj << /Title (stream\nx) >> endobj",
      "20 0 obj << /Title (a \\) >> stream\n) >> endobj",
      "20 0 obj << /Title (endobj) >> endobj",
      "20 0 obj << /A 1 % >> stream\n>> endobj",
    ]) {
      const clean = inspectPdf(withObjects(decoy));
      expect(clean).toMatchObject({ pages: 1, activeContent: false, textRows: ["3 pastillas QO de 20"] });
      expect(inspectPdf(withObjects(`${decoy}\n21 0 obj ${script} endobj`)).activeContent).toBe(true);
      const pages = "21 0 obj << /Type /Page >> endobj\n22 0 obj << /Type /Page >> endobj";
      expect(inspectPdf(withObjects(`${decoy}\n${pages}`)).pages).toBe(3);
    }
  });

  it("fails closed when an object cannot be delimited or is hidden in stream data", () => {
    for (const objects of [
      "20 0 obj << /Length 5 >> stream\nabc",
      "20 0 obj << /Title (sin cerrar endobj",
      "20 0 obj stream\nabc\nendstream endobj",
      `20 0 obj << /Length 0 >> stream\n21 0 obj ${script} endobj\nendstream endobj`,
      `20 % x\n0 obj ${script} endobj`,
    ]) {
      // Only the first case needs a file without a later endstream.
      const base = objects.endsWith("abc")
        ? Buffer.from("%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n", "latin1")
        : pdf(list);
      expect(() => inspectPdf(withObjects(objects, base))).toThrow(/no es un PDF válido/);
    }
  });

  it("finds escaped names and compressed objects", () => {
    expect(inspectPdf(withObjects("20 0 obj << /S /Java#53cript >> endobj")).activeContent).toBe(true);
    expect(inspectPdf(withObjects("20 0 obj << /Type /P#61ge >> endobj")).pages).toBe(2);
    const packed = (body: string) => {
      const index = "40 0 ";
      return flate(20, deflateSync(Buffer.from(index + body)), `/Type /ObjStm /N 1 /First ${index.length}`);
    };
    expect(inspectPdf(withObjects(packed(script))).activeContent).toBe(true);
    expect(inspectPdf(withObjects(packed("<< /Type /Page >>"))).pages).toBe(2);
    expect(inspectPdf(withObjects(packed("<< /Title (stream) >>")))).toMatchObject({ pages: 1, activeContent: false });
  });
});

describe("1-page PDF", () => {
  const rows = ["Buen dia, favor de cotizar", "3 pastillas QO de 20", "100 m cable 12 negro THW Condumex"];

  it("reads a typed PDF without a vision key", async () => {
    for (const deflate of [false, true]) {
      const intake = await readDocumentIntake({ name: "lista.pdf", buffer: pdf(textPage(rows), { deflate }) });
      expect(intake.lines.map((item) => item.parsed_qty)).toEqual([3, 100]);
      expect(intake.lines.every((item) => item.reading_note === null)).toBe(true);
      expect(intake.preview_lines.map((item) => item.line_numbers)).toEqual([[], [1], [2]]);
    }
  });

  it("sends scanned pages and hidden OCR text to the visual reader", async () => {
    const extract = stubVision([line({ rawLine: "3 pastillas QO de 20", quantity: 3 })]);
    await readDocumentIntake({ name: "a.pdf", buffer: pdf("q 612 0 0 792 0 0 cm /Im0 Do Q") });
    expect(inspectPdf(pdf(textPage(rows, "3 Tr"))).textRows).toBeNull();
    await readDocumentIntake({ name: "a.pdf", buffer: pdf(textPage(rows, "3 Tr")) });
    expect(extract).toHaveBeenCalledTimes(2);
  });

  it("rejects several pages, passwords and active content", async () => {
    const read = (buffer: Buffer) => readDocumentIntake({ name: "a.pdf", buffer });
    await expect(read(pdf(textPage(rows), { pages: 3 }))).rejects.toMatchObject({
      status: 422,
      code: "PDF_PAGE_LIMIT",
      message: expect.stringContaining("3 páginas"),
    });
    await expect(
      read(pdf(textPage(rows), { extra: "/OpenAction << /S /JavaScript /JS (app.alert(1)) >>" })),
    ).rejects.toMatchObject({ code: "FILE_REJECTED" });
    const encrypted = Buffer.from(
      pdf(textPage(rows)).toString("latin1").replace("/Root 1 0 R", "/Root 1 0 R /Encrypt 9 0 R"),
      "latin1",
    );
    await expect(read(encrypted)).rejects.toMatchObject({ message: expect.stringContaining("contraseña") });
  });
});
