import { beforeEach, describe, expect, it } from "vitest";
import { GET as listRfqsRoute } from "../../../app/api/rfqs/route";
import { GET as sourceRoute } from "../../../app/api/rfqs/[id]/source/route";
import {
  INBOX_POLL_MS,
  arrivalNotice,
  arrivalToast,
  inboxRefreshError,
  newInboxArrivals,
  originalMediaFile,
  originalSourceLabel,
  shouldOpenOriginalByDefault,
} from "../src/lib/inbox-live";
import { createInboundRfq, createRfq, getRfqSourceFile, listRfqs } from "../src/lib/quote-service";
import { originalDocumentFromFiles } from "../src/lib/original-document";
import type { RfqListItem } from "../src/lib/types";
import { resetAll, sandboxTenant } from "./helpers";

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("foto inbound")]);

function item(id: string, channel: RfqListItem["rfq"]["channel"]): RfqListItem {
  return {
    rfq: {
      id,
      distributor_id: "demo",
      customer_id: null,
      assigned_user_id: null,
      channel,
      status: "IN_REVIEW",
      source_files: [],
      raw_message: null,
      received_at: "2026-12-23T12:00:00.000Z",
    },
    folio: "COT-1",
    customer_id: null,
    customer_name: null,
    project_name: null,
    line_count: 1,
    estimated_total_mxn: 1,
    quote_status: "DRAFT",
    traffic: { red: 1, yellow: 0, green: 0, por_cotizar: 0 },
    copper_age_hours: null,
    copper_ttl_hours: 48,
    assigned_user_name: null,
    golden_rfq_id: null,
    title: null,
  };
}

describe("live inbox helpers", () => {
  it("polls inside the 3-5 second window", () => {
    expect(INBOX_POLL_MS).toBeGreaterThanOrEqual(3_000);
    expect(INBOX_POLL_MS).toBeLessThanOrEqual(5_000);
  });

  it("names the inbound channel in the Spanish arrival toast", () => {
    expect(arrivalToast("EMAIL")).toBe("Nueva solicitud por correo");
    expect(arrivalToast("WHATSAPP")).toBe("Nueva solicitud por WhatsApp");
    expect(arrivalToast("WEB")).toBe("Nueva solicitud desde la web");
  });

  it("does not toast the first inbox snapshot and then names later arrivals", () => {
    const first = [item("a", "EMAIL")];
    expect(newInboxArrivals(null, first)).toEqual([]);
    const known = new Set(["a"]);
    const arrivals = newInboxArrivals(known, [item("a", "EMAIL"), item("b", "WHATSAPP")]);
    expect(arrivals.map((row) => row.rfq.id)).toEqual(["b"]);
    expect(arrivalNotice(arrivals)).toBe("Nueva solicitud por WhatsApp");
  });

  it("keeps a Spanish inbox refresh error", () => {
    expect(inboxRefreshError(new Error("Error 503"))).toMatch(/No se pudo actualizar la bandeja/);
    expect(inboxRefreshError(new Error("Inicia sesión para continuar"))).toBe("Inicia sesión para continuar");
  });

  it("opens email and photo originals beside the traffic-light lines", () => {
    expect(shouldOpenOriginalByDefault({ channel: "EMAIL", previewKind: "TEXT", hasMedia: false })).toBe(true);
    expect(shouldOpenOriginalByDefault({ channel: "WEB", previewKind: "TEXT", hasMedia: false })).toBe(false);
    expect(originalSourceLabel({ channel: "EMAIL", previewKind: "TEXT", media: null })).toBe("Correo original");
    expect(
      originalMediaFile([{ name: "foto-whatsapp.jpg", mime: "image/jpeg" }]),
    ).toEqual({ name: "foto-whatsapp.jpg", mime: "image/jpeg" });
  });
});

describe("inbound original photo read path", () => {
  beforeEach(() => resetAll());

  it("stores a WhatsApp photo original in rfq_source_file without changing extracted lines", async () => {
    const tenant = await sandboxTenant();
    const created = await createInboundRfq(
      tenant,
      {
        files: [{ name: "foto-whatsapp.jpg", mime: "image/jpeg", buffer: JPEG, text: "3 pastillas QO de 20" }],
        contact: { phone: "+5215550001111" },
      },
      "ux-live-wa-photo",
      "WHATSAPP",
    );
    expect(created.rfq.channel).toBe("WHATSAPP");
    expect(created.rfq_lines.some((line) => /pastillas QO/i.test(line.raw_text))).toBe(true);
    expect(originalDocumentFromFiles([{ name: "foto-whatsapp.jpg", mime: "image/jpeg", buffer: JPEG }])?.mime).toBe(
      "image/jpeg",
    );
    const file = await getRfqSourceFile(tenant, created.rfq.id);
    expect(file.content.equals(JPEG)).toBe(true);
    expect(file.mime).toBe("image/jpeg");

    const listed = await listRfqs(tenant, {});
    expect(listed.some((row) => row.rfq.id === created.rfq.id)).toBe(true);

    const source = await sourceRoute(new Request(`http://voltquote.local/api/rfqs/${created.rfq.id}/source`), {
      params: Promise.resolve({ id: created.rfq.id }),
    });
    expect(source.status).toBe(200);
    expect(source.headers.get("content-type")).toBe("image/jpeg");
  });

  it("lists a newly created web RFQ on GET /api/rfqs for the live inbox poll", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "3 pastillas QO 1P 20A", customer_unassigned: true },
      "ux-live-web",
    );
    const response = await listRfqsRoute(new Request("http://voltquote.local/api/rfqs"));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: RfqListItem[] };
    expect(body.items.some((row) => row.rfq.id === created.rfq.id && row.rfq.channel === "WEB")).toBe(true);
  });
});
