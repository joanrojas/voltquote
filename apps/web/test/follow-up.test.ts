import { QUOTE_STATUSES } from "@voltquote/schema";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { GET as followUpRoute } from "../../../app/api/follow-up/route";
import PerdidasLayout from "../../../app/perdidas/layout";
import TableroLayout from "../../../app/tablero/layout";
import { LostSaleCapture } from "../src/components/LostSaleModal";
import { FollowUpTables } from "../src/components/inbox/follow-up-list";
import { prioritizeInbox } from "../src/components/inbox/quote-queue";
import {
  buildFollowUp,
  copperExpiresAt,
  draftWaitingLabel,
  formatElapsed,
  quoteActions,
  quoteValidity,
  validityLabel,
  type FollowUpSource,
} from "../src/lib/follow-up";
import { loadFollowUp } from "../src/lib/follow-up-service";
import { markQuoteSent } from "../src/lib/lost-sales";
import { approveQuote, createRfq } from "../src/lib/quote-service";
import { getStore } from "../src/lib/store";
import type { RfqListItem, RfqWorkspaceResponse } from "../src/lib/types";
import { resetAll, sandboxTenant, tenantB } from "./helpers";

const NOW = new Date("2026-12-22T18:00:00.000Z");

function source(folio: string, overrides: Partial<FollowUpSource> = {}): FollowUpSource {
  return {
    rfq_id: `rfq-${folio}`,
    folio,
    customer_name: "Tableros del Norte",
    project_name: null,
    total: 1160,
    currency: "MXN",
    status: "SENT",
    sent_at: "2026-12-21T18:00:00.000Z",
    approved_at: "2026-12-21T17:00:00.000Z",
    received_at: "2026-12-21T16:00:00.000Z",
    valid_until: "2026-12-28",
    copper_expires_at: null,
    ...overrides,
  };
}

describe("quote validity", () => {
  const at = (iso: string, copper: string | null = null) =>
    quoteValidity({ valid_until: "2026-12-24", copper_expires_at: copper }, new Date(iso));

  it("keeps valid_until good through the end of that day in Mexico City", () => {
    expect(at("2026-12-24T05:59:59.999Z")?.state).toBe("VIGENTE");
    expect(at("2026-12-24T06:00:00.000Z")?.state).toBe("POR_VENCER");
    expect(at("2026-12-25T05:59:59.999Z")?.state).toBe("POR_VENCER");
    expect(at("2026-12-25T06:00:00.000Z")).toEqual({
      state: "VENCIDA",
      expires_at: "2026-12-25T06:00:00.000Z",
      limited_by: "COTIZACION",
    });
  });

  it("uses the copper deadline when it comes first", () => {
    expect(at("2026-12-23T19:00:00.000Z", "2026-12-23T18:00:00.000Z")).toMatchObject({
      state: "VENCIDA",
      limited_by: "COBRE",
    });
    expect(at("2026-12-23T19:00:00.000Z", "2026-12-30T18:00:00.000Z")?.limited_by).toBe("COTIZACION");
  });

  it("returns no validity instead of a made-up date when nothing is stored", () => {
    expect(quoteValidity({ valid_until: "", copper_expires_at: null }, NOW)).toBeNull();
    expect(validityLabel(null, NOW)).toBe("Sin vigencia registrada");
  });

  it("counts copper from confirmation or ERP price date, capped at approval, earliest line wins", () => {
    const approved = "2026-12-21T12:00:00.000Z";
    const line = (confirmed_at: string | null, price_updated_at: string | null) => ({ confirmed_at, price_updated_at });
    expect(copperExpiresAt([line(null, "2026-12-20T12:00:00.000Z")], approved, 48)).toBe("2026-12-22T12:00:00.000Z");
    expect(copperExpiresAt([line("2026-12-21T10:00:00.000Z", "2026-12-01T00:00:00.000Z")], approved, 48)).toBe(
      "2026-12-23T10:00:00.000Z",
    );
    // The catalog refreshed after approval: the buyer still holds the older price.
    expect(copperExpiresAt([line(null, "2026-12-22T09:00:00.000Z")], approved, 48)).toBe("2026-12-23T12:00:00.000Z");
    expect(
      copperExpiresAt([line(null, "2026-12-21T06:00:00.000Z"), line(null, "2026-12-20T06:00:00.000Z")], approved, 48),
    ).toBe("2026-12-22T06:00:00.000Z");
    expect(copperExpiresAt([], approved, 48)).toBeNull();
  });

  it("labels time in Spanish", () => {
    expect(formatElapsed(20_000)).toBe("1 min");
    expect(formatElapsed(5 * 3_600_000)).toBe("5 h");
    expect(formatElapsed(72 * 3_600_000)).toBe("3 días");
    expect(validityLabel(at("2026-12-23T16:00:00.000Z", "2026-12-23T18:00:00.000Z"), new Date("2026-12-23T16:00:00.000Z"))).toBe(
      "Cobre: vence en 2 h",
    );
  });
});

describe("follow-up lists", () => {
  it("lists sent quotes without a result, oldest first", () => {
    const { waiting } = buildFollowUp(
      [
        source("B", { sent_at: "2026-12-22T10:00:00.000Z" }),
        source("A", { sent_at: "2026-12-18T10:00:00.000Z" }),
        source("C", { sent_at: null, approved_at: "2026-12-20T10:00:00.000Z" }),
        source("WON", { status: "WON" }),
        source("LOST", { status: "LOST" }),
        source("DRAFT", { status: "DRAFT" }),
      ],
      NOW,
    );
    expect(waiting.map((item) => item.folio)).toEqual(["A", "C", "B"]);
  });

  it("adds approved quotes only when they are expiring or expired", () => {
    const approved = (folio: string, valid_until: string) =>
      source(folio, { status: "APPROVED", sent_at: null, valid_until });
    const { waiting, unsent_expiring } = buildFollowUp(
      [approved("LATER", "2026-12-29"), approved("TODAY", "2026-12-22"), approved("PAST", "2026-12-20")],
      NOW,
    );
    expect(waiting).toEqual([]);
    expect(unsent_expiring.map((item) => [item.folio, item.validity?.state])).toEqual([
      ["PAST", "VENCIDA"],
      ["TODAY", "POR_VENCER"],
    ]);
  });

  it("renders both lists and an empty state", () => {
    const render = (quotes: FollowUpSource[]) =>
      renderToStaticMarkup(
        createElement(FollowUpTables, { data: { ...buildFollowUp(quotes, NOW), generated_at: NOW.toISOString() } }),
      );
    const markup = render([source("COT-1"), source("COT-2", { status: "APPROVED", valid_until: "2026-12-22" })]);
    expect(markup).toContain("Enviadas sin respuesta");
    expect(markup).toContain("Enviada hace 24 h");
    expect(markup).toContain("Aprobadas sin enviar, vencidas o por vencer");
    expect(render([])).toContain("No hay cotizaciones por dar seguimiento.");
  });
});

describe("waiting time in the inbox", () => {
  const old = "2026-12-20T12:00:00.000Z";

  it("shows plain elapsed time, and only while the quote is a draft", () => {
    const live = QUOTE_STATUSES.filter((status) => draftWaitingLabel(status, old, NOW.getTime()) !== null);
    expect(live).toEqual(["DRAFT"]);
    expect(draftWaitingLabel("DRAFT", new Date(NOW.getTime() - 12 * 60_000).toISOString(), NOW.getTime())).toBe(
      "Recibida hace 12 min",
    );
  });

  it("does not let an old closed quote outrank a draft", () => {
    const item = (id: string, quote_status: RfqListItem["quote_status"], received_at: string, red: number) =>
      ({
        rfq: { id, received_at },
        quote_status,
        traffic: { red, yellow: 0, green: 0, por_cotizar: 0 },
      }) as RfqListItem;
    const sorted = prioritizeInbox([
      item("won", "WON", old, 9),
      item("draft", "DRAFT", "2026-12-22T17:00:00.000Z", 1),
    ]);
    expect(sorted.map((entry) => entry.rfq.id)).toEqual(["draft", "won"]);
  });
});

describe("next actions", () => {
  function panel(status: RfqWorkspaceResponse["quote"]["status"], loss_reason: string | null = null) {
    const workspace = {
      rfq: { id: "r1", customer_id: "c1" },
      quote: { status, folio: "COT-1", loss_reason },
      quote_lines: [],
      totals: { grand_total: 1160, currency: "MXN" },
      customer: null,
    } as unknown as RfqWorkspaceResponse;
    return renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(LostSaleCapture, { rfqId: "r1", workspace, onChanged: () => undefined }),
      ),
    );
  }

  it("follows the server rules for each status", () => {
    expect(quoteActions("APPROVED")).toEqual({
      markSent: true,
      confirmOrderEarly: true,
      recordResult: false,
      loseLine: false,
    });
    expect(quoteActions("SENT")).toMatchObject({ markSent: false, recordResult: true, loseLine: true });
    expect(quoteActions("WON")).toMatchObject({ recordResult: false, loseLine: true });
    for (const status of ["DRAFT", "LOST"] as const) {
      expect(Object.values(quoteActions(status))).toEqual([false, false, false, false]);
    }
  });

  it("offers send on approved quotes, then won or lost, without internal status names", () => {
    expect(panel("DRAFT")).toBe("");
    const approved = panel("APPROVED");
    expect(approved).toContain("Enviar por WhatsApp");
    expect(approved).toContain("Marcar como enviada");
    expect(approved).not.toContain(">Perdida<");
    const sent = panel("SENT");
    expect(sent).toContain(">Ganada<");
    expect(sent).toContain(">Perdida<");
    expect(sent).not.toContain("Marcar como enviada");
    expect(sent).not.toContain("Enviar por WhatsApp");
    const lost = panel("LOST", "SIN_STOCK");
    expect(lost).toContain("Sin existencia");
    for (const markup of [approved, sent, panel("WON"), lost]) {
      expect(markup).not.toMatch(/APPROVED|SENT|WON|LOST|SIN_STOCK|snapshot/);
    }
  });
});

describe("GET /api/follow-up", () => {
  beforeEach(() => resetAll());

  it("stores the send date and lists the quote for its own tenant only", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "3 pastillas QO 1P 20A", customer_erp_id: "CLI-0482" },
      "follow-create",
    );
    const id = created.rfq.id;
    await approveQuote(tenant, id, created.quote.version, "follow-approve");
    expect((await loadFollowUp(tenant)).waiting.map((item) => item.rfq_id)).not.toContain(id);

    await markQuoteSent(tenant, id, "follow-send");
    const stored = getStore(tenant.distributor_id).rfqs.get(id)!;
    const audit = getStore(tenant.distributor_id).audit.find(
      (entry) => entry.action === "MARK_SENT" && entry.entity_id === stored.quote.id,
    );
    expect(stored.sent_at).toBe(audit?.created_at);

    const mine = (await loadFollowUp(tenant)).waiting.find((item) => item.rfq_id === id);
    expect(mine).toMatchObject({ sent_at: stored.sent_at, valid_until: stored.quote.valid_until });

    delete stored.sent_at;
    const legacy = (await loadFollowUp(tenant)).waiting.find((item) => item.rfq_id === id);
    expect(legacy?.sent_at).toBe(audit?.created_at);

    expect((await loadFollowUp(tenantB())).waiting).toEqual([]);
  });

  it("rejects an invalid filter with a Spanish 400", async () => {
    const response = await followUpRoute(new Request(`http://localhost/api/follow-up?project=${"x".repeat(200)}`));
    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toContain("demasiado largo");
  });
});

describe("Resultados tabs", () => {
  it("links both pages and marks the open one", () => {
    const tablero = renderToStaticMarkup(createElement(TableroLayout, null, "contenido"));
    const perdidas = renderToStaticMarkup(createElement(PerdidasLayout, null, "contenido"));
    for (const markup of [tablero, perdidas]) {
      expect(markup).toContain('href="/tablero"');
      expect(markup).toContain('href="/perdidas"');
      expect(markup).toContain("contenido");
    }
    expect(tablero).toMatch(/aria-current="page"[^>]*>Indicadores/);
    expect(perdidas).toMatch(/aria-current="page"[^>]*>Pérdidas/);
  });
});
