import ExcelJS from "exceljs";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SourcePane } from "../src/components/rfq/source-pane";
import { extractInboundBom, parseInboundEmailPayload } from "../src/lib/inbound/email-parser";
import { MAX_SPREADSHEET_ROWS } from "../src/lib/inbound/limits";
import { readRfqSources, type RfqSourceFileInput } from "../src/lib/inbound/rfq-sources";
import { createInboundRfq, createRfq } from "../src/lib/quote-service";
import { MAX_RFQ_FILES, MAX_UPLOAD_BYTES } from "../src/lib/upload-limits";
import { resetAll, sandboxTenant } from "./helpers";

const file = (name: string, content: string | Buffer): RfqSourceFileInput => ({
  name,
  mime: "application/octet-stream",
  buffer: Buffer.from(content as string),
});
const csv = (name: string, row: string) => file(name, `Cantidad,U.M.,Descripción\n${row}\n`);
const A = csv("a.csv", "3,PZA,Pastilla QO 1P 20A");
const B = csv("b.csv", "5,PZA,Contacto duplex Leviton");
const web = { allowDocument: true };

async function xlsx(rows: number): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Lista");
  sheet.addRow(["Cantidad", "U.M.", "Descripción"]);
  for (let i = 0; i < rows; i += 1) sheet.addRow([2, "PZA", "Pastilla QO 1P 20A"]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

beforeEach(() => resetAll());
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.MALWARE_SCAN_URL;
});

describe("all sources of one RFQ", () => {
  it("quotes two CSVs, an Excel and the pasted text in order, each line with its source", async () => {
    const quote = await createRfq(
      await sandboxTenant(),
      {
        files: [A, B, file("c.xlsx", await xlsx(1))],
        pasted_text: "100 metros del cable 12 negro THW Condumex",
        customer_unassigned: true,
      },
      "multi",
    );
    expect(quote.rfq_lines.map((line) => line.line_number)).toEqual([1, 2, 3, 4]);
    expect(quote.rfq_lines.map((line) => line.source_ref.file)).toEqual(["a.csv", "b.csv", "c.xlsx", undefined]);
    expect(quote.rfq_lines.map((line) => line.raw_text).join("|")).toMatch(/QO.*Leviton.*QO.*cable 12/);
    expect(quote.rfq.source_files.map((entry) => entry.name)).toEqual(["a.csv", "b.csv", "c.xlsx"]);
    expect(quote.source_preview.kind).toBe("MULTI");
    expect(quote.source_preview.warnings).toBeUndefined();
    const html = renderToStaticMarkup(
      createElement(SourcePane, {
        rfqId: quote.rfq.id,
        preview: quote.source_preview,
        active: quote.quote_lines[1]!,
        onSelectLine: () => undefined,
      }),
    );
    for (const text of ["a.csv", "b.csv", "c.xlsx", "Texto pegado", "cable 12 negro"]) expect(html).toContain(text);
    expect(html.match(/<tr class="bg-amber-100"/g)).toHaveLength(1);
  });

  it("names unsupported and unreadable files and still quotes the rest", async () => {
    const { lines, preview } = await readRfqSources(
      { files: [A, file("plano.dwg", "x"), file("binario.csv", Buffer.from([0, 1, 2])), file("roto.xlsx", "no zip")] },
      web,
    );
    expect(lines).toHaveLength(1);
    const warnings = preview.warnings!.join("\n");
    for (const name of ["plano.dwg", "binario.csv", "roto.xlsx"]) expect(warnings).toContain(`«${name}» no se leyó`);
  });

  it("names every file when none could be read", async () => {
    await expect(
      readRfqSources({ files: [file("plano.dwg", "x"), file("binario.csv", Buffer.from([0]))] }, web),
    ).rejects.toMatchObject({ message: expect.stringMatching(/plano\.dwg.*binario\.csv/s) });
  });

  it("keeps urgency and si-no-hay sentences as notes on the quote", async () => {
    const { lines, preview } = await readRfqSources(
      {
        pasted_text: "3 pastillas QO 1P 20A\nme urge pa mañana\nsi no hay cal 12 mándame cal 10",
      },
      web,
    );
    expect(lines.map((line) => line.raw_text)).toEqual(["3 pastillas QO 1P 20A"]);
    const warnings = preview.warnings!.join("\n");
    expect(warnings).toContain("me urge pa mañana");
    expect(warnings).toContain("si no hay cal 12 mándame cal 10");
  });

  it("names a cover note that is not material instead of quoting it", async () => {
    const note = await readRfqSources({ files: [A], pasted_text: "Les mando la relación de la obra" }, web);
    expect(note.lines).toHaveLength(1);
    expect(note.preview.warnings!.join()).toContain("la relación de la obra");
    const greeting = await readRfqSources({ files: [A], pasted_text: "Buen día, adjunto la lista" }, web);
    expect(greeting.lines).toHaveLength(1);
    expect(greeting.preview.warnings!.join()).toContain("Texto del mensaje");
    expect(greeting.preview.parts?.at(-1)?.text).toContain("adjunto la lista");
  });

  it("keeps the source clear when two files share a name", async () => {
    const { lines } = await readRfqSources({ files: [A, { ...B, name: "a.csv" }] }, web);
    expect(lines.map((line) => line.source_ref.file)).toEqual(["a.csv", "a (2).csv"]);
  });

  it("rejects a photo or PDF combined with other sources", async () => {
    const photo = file("foto.jpg", Buffer.from([0xff, 0xd8, 0xff]));
    for (const input of [{ files: [A, photo] }, { files: [photo], pasted_text: "3 pastillas" }]) {
      await expect(readRfqSources(input, web)).rejects.toMatchObject({
        status: 400,
        message: expect.stringContaining("una sola foto o PDF"),
      });
    }
  });
});

describe("caps still apply to every file", () => {
  it("limits the number of files and their total size", async () => {
    const many = Array.from({ length: MAX_RFQ_FILES + 1 }, (_, idx) => ({ ...A, name: `${idx}.csv` }));
    await expect(
      createRfq(await sandboxTenant(), { files: many, customer_unassigned: true }, "many"),
    ).rejects.toMatchObject({ status: 400 });
    const half = Buffer.alloc(MAX_UPLOAD_BYTES / 2 + 1, "a");
    await expect(
      readRfqSources({ files: [file("a.csv", half), file("b.csv", half)] }, web),
    ).rejects.toMatchObject({ status: 413 });
  });

  it("applies the row limit to web files, also when only the second one is too long", async () => {
    const long = file("largo.csv", `Cantidad,U.M.,Descripción\n${"1,PZA,Pastilla QO\n".repeat(MAX_SPREADSHEET_ROWS + 1)}`);
    await expect(readRfqSources({ files: [A, long] }, web)).rejects.toMatchObject({
      status: 413,
      message: expect.stringContaining("largo.csv"),
    });
    const excel = file("largo.xlsx", await xlsx(MAX_SPREADSHEET_ROWS + 1));
    await expect(readRfqSources({ files: [A, excel] }, web)).rejects.toMatchObject({ status: 413 });
  });

  it("stops the intake when the antivirus rejects any file or does not answer", async () => {
    process.env.MALWARE_SCAN_URL = "https://scan.test/";
    let calls = 0;
    vi.stubGlobal("fetch", async () => Response.json({ clean: (calls += 1) === 1 }));
    await expect(readRfqSources({ files: [A, B] }, web)).rejects.toMatchObject({ code: "FILE_REJECTED" });
    expect(calls).toBe(2);
    vi.stubGlobal("fetch", async () => {
      throw new Error("down");
    });
    await expect(readRfqSources({ files: [A] }, web)).rejects.toMatchObject({ status: 503 });
  });
});

describe("inbound email attachments", () => {
  it("combines attachments and body and names what it could not read", async () => {
    const attachment = (Name: string, content: string) => ({
      Name,
      Content: Buffer.from(content).toString("base64"),
      ContentType: "application/octet-stream",
    });
    const email = parseInboundEmailPayload({
      From: "compras@cliente.mx",
      To: "cotizaciones+demo@inbound.voltquote.mx",
      Subject: "Lista",
      MessageID: "<m@cliente.mx>",
      TextBody: "100 metros del cable 12 negro THW Condumex",
      Attachments: [
        attachment("a.csv", A.buffer.toString()),
        attachment("b.csv", B.buffer.toString()),
        attachment("plano.dwg", "x"),
      ],
    });
    const quote = await createInboundRfq(await sandboxTenant(), await extractInboundBom(email), "mail", "EMAIL");
    expect(quote.rfq_lines.map((line) => line.source_ref.file)).toEqual(["a.csv", "b.csv", undefined]);
    expect(quote.source_preview.warnings!.join()).toContain("plano.dwg");
    expect(quote.rfq.customer_id).toBeNull();
  });
});
