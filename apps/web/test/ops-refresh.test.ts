import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as emailPost } from "../../../app/api/webhooks/email/inbound/route";
import { PATCH as refreshPatch } from "../../../app/api/catalog/refresh/route";
import { commitCatalogUpload, previewCatalogUpload } from "../src/lib/catalog-import";
import { defaultCatalogInboundEmail, resolveCatalogInboundDistributor } from "../src/lib/catalog-email";
import { confirmPendingCatalogRefresh } from "../src/lib/catalog-refresh";
import {
  listCatalogRefreshEvents,
  readCatalogRefreshPending,
  writeCatalogRefreshSettings,
} from "../src/lib/catalog-refresh-store";
import { createRfq, getWorkspace, searchCatalog } from "../src/lib/quote-service";
import { refreshCatalogOverlay } from "../src/lib/catalog-overlay";
import { loadSandboxCatalog } from "../src/lib/sandbox-data";
import { resetResendReceivingClient, setResendReceivingClient } from "../src/lib/inbound/resend-client";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { TENANT_B_ID } from "../src/lib/types";
import { resetAll, sandboxTenant, tenantB } from "./helpers";
import type { TenantContext } from "../src/lib/tenant";

const HEADER =
  "Clave,CodigoFabricante,Descripcion,Marca,Unidad,PrecioLista,Moneda,Costo,Existencia,Sucursal,FechaPrecio";

function csv(rows: string[]): { name: string; bytes: Buffer } {
  return { name: "catalogo.csv", bytes: Buffer.from([HEADER, ...rows].join("\n"), "utf8") };
}

function postmarkCatalog(args: {
  to: string;
  from: string;
  csv: string;
  messageId: string;
  filename?: string;
}): Request {
  const payload = {
    From: args.from,
    To: args.to,
    Subject: "Lista de precios",
    MessageID: args.messageId,
    TextBody: "Adjunto catalogo",
    Attachments: [
      {
        Name: args.filename ?? "catalogo.csv",
        Content: Buffer.from(args.csv, "utf8").toString("base64"),
        ContentType: "text/csv",
      },
    ],
  };
  const body = JSON.stringify(payload);
  return new Request("http://voltquote.test/api/webhooks/email/inbound", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-postmark-webhook-secret": process.env.POSTMARK_WEBHOOK_SECRET ?? "",
    },
    body,
  });
}

const RESEND_SECRET_BYTES = Buffer.from("resend-ops-refresh-secret");
const RESEND_SECRET = `whsec_${RESEND_SECRET_BYTES.toString("base64")}`;

function svixHeaders(body: string, id = "msg_ops_refresh_resend") {
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHmac("sha256", RESEND_SECRET_BYTES).update(`${id}.${timestamp}.${body}`).digest("base64");
  return {
    "svix-id": id,
    "svix-timestamp": String(timestamp),
    "svix-signature": `v1,${digest}`,
  };
}

describe("OPS-REFRESH catalog reload", () => {
  const originalDirectory = process.env.VOLTQUOTE_USER_DIRECTORY;
  const originalResendSecret = process.env.RESEND_WEBHOOK_SECRET;

  beforeEach(() => {
    resetAll();
    resetResendReceivingClient();
    process.env.POSTMARK_WEBHOOK_SECRET = "postmark-ops-refresh-secret";
    if (originalDirectory === undefined) delete process.env.VOLTQUOTE_USER_DIRECTORY;
    else process.env.VOLTQUOTE_USER_DIRECTORY = originalDirectory;
    if (originalResendSecret === undefined) delete process.env.RESEND_WEBHOOK_SECRET;
    else process.env.RESEND_WEBHOOK_SECRET = originalResendSecret;
  });

  afterEach(() => {
    resetResendReceivingClient();
    if (originalDirectory === undefined) delete process.env.VOLTQUOTE_USER_DIRECTORY;
    else process.env.VOLTQUOTE_USER_DIRECTORY = originalDirectory;
    if (originalResendSecret === undefined) delete process.env.RESEND_WEBHOOK_SECRET;
    else process.env.RESEND_WEBHOOK_SECRET = originalResendSecret;
  });

  it("compares a repeat file with known columns and keeps price_updated_at", async () => {
    const tenant = await sandboxTenant();
    const first = csv(["VQREF1,VQREF1,GABINETE REFRESH,GENERICO,PZA,100.00,MXN,70.00,8,CEDIS_MTY,14/12/2026"]);
    await commitCatalogUpload(tenant, first, "refresh-1");
    const firstPrice = (await loadSandboxCatalog()).priceBySku.get("VQREF1");
    expect(firstPrice?.price_updated_at.startsWith("2026-12-14")).toBe(true);

    const second = csv(["VQREF1,VQREF1,GABINETE REFRESH,GENERICO,PZA,100.00,MXN,70.00,9,CEDIS_MTY,20/12/2026"]);
    const preview = await previewCatalogUpload(tenant, second);
    expect(preview.needs_mapping).toBe(false);
    expect(preview.mapping_source).toBe("RECOGNIZED");
    expect(preview.refresh.changed_skus).toContain("VQREF1");
    expect(preview.refresh.needs_confirmation).toBe(false);

    await commitCatalogUpload(tenant, second, "refresh-2");
    const live = (await loadSandboxCatalog()).priceBySku.get("VQREF1");
    expect(live?.price_updated_at).toBe(firstPrice?.price_updated_at);
  });

  it("shows the largest price changes and waits when a jump is large", async () => {
    const tenant = await sandboxTenant();
    await commitCatalogUpload(
      tenant,
      csv(["VQJMP1,VQJMP1,GABINETE SALTO,GENERICO,PZA,100.00,MXN,70.00,8,CEDIS_MTY,14/12/2026"]),
      "jump-1",
    );
    const jumped = csv(["VQJMP1,VQJMP1,GABINETE SALTO,GENERICO,PZA,150.00,MXN,70.00,8,CEDIS_MTY,20/12/2026"]);
    const preview = await previewCatalogUpload(tenant, jumped);
    expect(preview.refresh.largest_price_changes[0]).toMatchObject({
      erp_sku_id: "VQJMP1",
      previous_price: 100,
      next_price: 150,
      change_pct: 50,
    });
    expect(preview.refresh.needs_confirmation).toBe(true);
    await expect(commitCatalogUpload(tenant, jumped, "jump-2")).rejects.toMatchObject({
      status: 409,
      code: "CATALOG_CONFIRMATION_REQUIRED",
    });
    await commitCatalogUpload(tenant, jumped, "jump-3", null, true);
    expect((await loadSandboxCatalog()).priceBySku.get("VQJMP1")?.list_price).toBe(150);
  });

  it("lists missing products from the previous import", async () => {
    const tenant = await sandboxTenant();
    await commitCatalogUpload(
      tenant,
      csv([
        "VQMIS1,VQMIS1,UNO,GENERICO,PZA,10.00,MXN,7.00,1,CEDIS_MTY,14/12/2026",
        "VQMIS2,VQMIS2,DOS,GENERICO,PZA,11.00,MXN,7.00,1,CEDIS_MTY,14/12/2026",
      ]),
      "miss-1",
    );
    const preview = await previewCatalogUpload(
      tenant,
      csv(["VQMIS1,VQMIS1,UNO,GENERICO,PZA,10.00,MXN,7.00,1,CEDIS_MTY,14/12/2026"]),
    );
    expect(preview.refresh.missing_skus).toContain("VQMIS2");
  });

  it("accepts an approved sender and rejects an unapproved sender with a record", async () => {
    const tenant = await sandboxTenant();
    await writeCatalogRefreshSettings(tenant.distributor_id, {
      email_loading_enabled: true,
      approved_senders: ["catalogo@norte.demo"],
      catalog_inbound_email: defaultCatalogInboundEmail(tenant.distributor_id),
    });
    const body = [HEADER, "VQMAIL1,VQMAIL1,GABINETE CORREO,GENERICO,PZA,88.00,MXN,50.00,3,CEDIS_MTY,14/12/2026"].join(
      "\n",
    );

    const denied = await emailPost(
      postmarkCatalog({
        to: defaultCatalogInboundEmail(tenant.distributor_id),
        from: "intruso@otro.mx",
        csv: body,
        messageId: "<catalog-denied@test>",
      }),
    );
    expect(denied.status).toBe(403);
    const deniedBody = (await denied.json()) as { error: { code: string } };
    expect(deniedBody.error.code).toBe("SENDER_FORBIDDEN");
    const events = await listCatalogRefreshEvents(tenant.distributor_id);
    expect(events.some((event) => event.kind === "REJECTED_SENDER")).toBe(true);
    expect((await loadSandboxCatalog()).skuById.has("VQMAIL1")).toBe(false);

    const accepted = await emailPost(
      postmarkCatalog({
        to: defaultCatalogInboundEmail(tenant.distributor_id),
        from: "catalogo@norte.demo",
        csv: body,
        messageId: "<catalog-ok@test>",
      }),
    );
    expect(accepted.status).toBe(200);
    expect((await loadSandboxCatalog()).priceBySku.get("VQMAIL1")?.list_price).toBe(88);
  });

  it("does not let one distributor load or see another distributor catalog", async () => {
    const tenant = await sandboxTenant();
    await commitCatalogUpload(
      tenant,
      csv(["VQISO1,VQISO1,GABINETE AISLADO,GENERICO,PZA,33.00,MXN,20.00,2,CEDIS_MTY,14/12/2026"]),
      "iso-a",
    );
    await writeCatalogRefreshSettings(TENANT_B_ID, {
      email_loading_enabled: true,
      approved_senders: ["b@tenant.demo"],
      catalog_inbound_email: defaultCatalogInboundEmail(TENANT_B_ID),
    });

    const other = tenantB();
    expect((await loadSandboxCatalog()).skuById.has("VQISO1")).toBe(true);
    const previewBody = await previewCatalogUpload(
      other,
      csv(["VQISO1,VQISO1,OTRO,GENERICO,PZA,9.00,MXN,5.00,1,CEDIS_MTY,14/12/2026"]),
    );
    expect(previewBody.refresh.new_skus).toContain("VQISO1");

    expect((await searchCatalog(other, "VQISO1")).some((item) => item.erp_sku_id === "VQISO1")).toBe(false);
    expect((await refreshCatalogOverlay(TENANT_B_ID)).skus.has("VQISO1")).toBe(false);

    const stolen = await emailPost(
      postmarkCatalog({
        to: defaultCatalogInboundEmail(TENANT_B_ID),
        from: "catalogo@norte.demo",
        csv: [HEADER, "VQISO2,VQISO2,NO DEBE ENTRAR,GENERICO,PZA,1.00,MXN,1.00,1,CEDIS_MTY,14/12/2026"].join("\n"),
        messageId: "<catalog-stolen@test>",
      }),
    );
    expect(stolen.status).toBe(403);
    expect((await listCatalogRefreshEvents(TENANT_B_ID)).some((event) => event.kind === "REJECTED_SENDER")).toBe(true);
    expect((await loadSandboxCatalog()).skuById.has("VQISO2")).toBe(false);
    expect(other.distributor_id).toBe(TENANT_B_ID);
  });

  it("resolves a private catalog address for a hosted distributor from the user directory", async () => {
    const pilotId = "00000000-0000-4000-8000-000000000077";
    process.env.VOLTQUOTE_USER_DIRECTORY = JSON.stringify([
      {
        email: "dueno@piloto.mx",
        user_id: "00000000-0000-4000-8000-000000000177",
        distributor_id: pilotId,
        full_name: "Dueño Piloto",
        role: "OWNER",
        active: true,
      },
    ]);
    await expect(resolveCatalogInboundDistributor([defaultCatalogInboundEmail(pilotId)])).resolves.toBe(pilotId);
    await writeCatalogRefreshSettings(pilotId, {
      email_loading_enabled: true,
      approved_senders: ["erp@piloto.mx"],
      catalog_inbound_email: "catalogo@piloto.mx",
    });
    await expect(resolveCatalogInboundDistributor(["catalogo@piloto.mx"])).resolves.toBe(pilotId);
    await expect(resolveCatalogInboundDistributor(["catalogo@ziantuuyun.resend.app"])).rejects.toMatchObject({
      status: 404,
      code: "TENANT_UNMAPPED",
    });
    expect(await resolveCatalogInboundDistributor([defaultCatalogInboundEmail(SANDBOX_DISTRIBUTOR_ID)])).toBe(
      SANDBOX_DISTRIBUTOR_ID,
    );
  });

  it("does not let a hosted seller confirm a large price jump or many missing products", async () => {
    const owner = await sandboxTenant();
    await commitCatalogUpload(
      owner,
      csv(["VQOWN1,VQOWN1,GABINETE DUENO,GENERICO,PZA,100.00,MXN,70.00,8,CEDIS_MTY,14/12/2026"]),
      "owner-jump-1",
    );
    const jumped = csv(["VQOWN1,VQOWN1,GABINETE DUENO,GENERICO,PZA,160.00,MXN,70.00,8,CEDIS_MTY,20/12/2026"]);
    const seller: TenantContext = {
      ...owner,
      actor_id: "user:seller-hosted",
      viewer_mode: "hosted",
      user: { ...owner.user, role: "REP" },
    };
    await expect(commitCatalogUpload(seller, jumped, "seller-jump", null, true)).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });
    expect((await loadSandboxCatalog()).priceBySku.get("VQOWN1")?.list_price).toBe(100);

    await commitCatalogUpload(
      owner,
      csv([
        "VQOWN1,VQOWN1,GABINETE DUENO,GENERICO,PZA,100.00,MXN,70.00,8,CEDIS_MTY,14/12/2026",
        "VQOWN2,VQOWN2,DOS,GENERICO,PZA,10.00,MXN,7.00,1,CEDIS_MTY,14/12/2026",
        "VQOWN3,VQOWN3,TRES,GENERICO,PZA,11.00,MXN,7.00,1,CEDIS_MTY,14/12/2026",
        "VQOWN4,VQOWN4,CUATRO,GENERICO,PZA,12.00,MXN,7.00,1,CEDIS_MTY,14/12/2026",
        "VQOWN5,VQOWN5,CINCO,GENERICO,PZA,13.00,MXN,7.00,1,CEDIS_MTY,14/12/2026",
        "VQOWN6,VQOWN6,SEIS,GENERICO,PZA,14.00,MXN,7.00,1,CEDIS_MTY,14/12/2026",
      ]),
      "owner-miss-1",
      null,
      true,
    );
    const partial = csv(["VQOWN1,VQOWN1,GABINETE DUENO,GENERICO,PZA,100.00,MXN,70.00,8,CEDIS_MTY,14/12/2026"]);
    const missingPreview = await previewCatalogUpload(owner, partial);
    expect(missingPreview.refresh.needs_confirmation).toBe(true);
    await expect(commitCatalogUpload(seller, partial, "seller-miss", null, true)).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });
  });

  it("accepts a Resend email.received catalog webhook through the live inbound route", async () => {
    const tenant = await sandboxTenant();
    const catalogTo = defaultCatalogInboundEmail(tenant.distributor_id);
    await writeCatalogRefreshSettings(tenant.distributor_id, {
      email_loading_enabled: true,
      approved_senders: ["catalogo@norte.demo"],
      catalog_inbound_email: catalogTo,
    });
    const csvBody = [HEADER, "VQRES1,VQRES1,GABINETE RESEND,GENERICO,PZA,77.00,MXN,40.00,2,CEDIS_MTY,14/12/2026"].join(
      "\n",
    );
    process.env.RESEND_WEBHOOK_SECRET = RESEND_SECRET;
    setResendReceivingClient({
      async fetchReceivedEmail() {
        return {
          email_id: "resend-catalog-1",
          message_id: "<catalog-resend@test>",
          from: "catalogo@norte.demo",
          to: [catalogTo],
          subject: "Lista de precios",
          text: "Adjunto catalogo",
          html: "",
          plain_text: "Adjunto catalogo",
          attachments: [
            {
              id: "att-1",
              filename: "catalogo.csv",
              mime: "text/csv",
              status: "fetched",
              buffer: Buffer.from(csvBody, "utf8"),
            },
          ],
        };
      },
    });
    const payload = JSON.stringify({
      type: "email.received",
      data: {
        email_id: "resend-catalog-1",
        from: "catalogo@norte.demo",
        to: [catalogTo],
        message_id: "<catalog-resend@test>",
      },
    });
    const response = await emailPost(
      new Request("http://voltquote.test/api/webhooks/email/inbound", {
        method: "POST",
        headers: { "content-type": "application/json", ...svixHeaders(payload) },
        body: payload,
      }),
    );
    expect(response.status).toBe(200);
    expect((await loadSandboxCatalog()).priceBySku.get("VQRES1")?.list_price).toBe(77);
  });

  it("does not recreate a confirmed pending catalog refresh when the same webhook is replayed", async () => {
    const tenant = await sandboxTenant();
    await commitCatalogUpload(
      tenant,
      csv(["VQREP1,VQREP1,GABINETE REPLAY,GENERICO,PZA,100.00,MXN,70.00,8,CEDIS_MTY,14/12/2026"]),
      "replay-base",
    );
    await writeCatalogRefreshSettings(tenant.distributor_id, {
      email_loading_enabled: true,
      approved_senders: ["catalogo@norte.demo"],
      catalog_inbound_email: defaultCatalogInboundEmail(tenant.distributor_id),
    });
    const jumped = [HEADER, "VQREP1,VQREP1,GABINETE REPLAY,GENERICO,PZA,160.00,MXN,70.00,8,CEDIS_MTY,20/12/2026"].join(
      "\n",
    );
    const first = await emailPost(
      postmarkCatalog({
        to: defaultCatalogInboundEmail(tenant.distributor_id),
        from: "catalogo@norte.demo",
        csv: jumped,
        messageId: "<catalog-replay@test>",
      }),
    );
    expect(first.status).toBe(200);
    expect(await readCatalogRefreshPending(tenant.distributor_id)).not.toBeNull();
    await confirmPendingCatalogRefresh(tenant, "replay-confirm", true);
    expect(await readCatalogRefreshPending(tenant.distributor_id)).toBeNull();
    const pendingEvents = (await listCatalogRefreshEvents(tenant.distributor_id)).filter((event) => event.kind === "PENDING");

    const replay = await emailPost(
      postmarkCatalog({
        to: defaultCatalogInboundEmail(tenant.distributor_id),
        from: "catalogo@norte.demo",
        csv: jumped,
        messageId: "<catalog-replay@test>",
      }),
    );
    expect(replay.status).toBe(200);
    expect(await readCatalogRefreshPending(tenant.distributor_id)).toBeNull();
    expect(
      (await listCatalogRefreshEvents(tenant.distributor_id)).filter((event) => event.kind === "PENDING"),
    ).toHaveLength(pendingEvents.length);
    expect((await loadSandboxCatalog()).priceBySku.get("VQREP1")?.list_price).toBe(160);
  });

  it("stores a catalog email attachment filename of at most 120 characters", async () => {
    const tenant = await sandboxTenant();
    await commitCatalogUpload(
      tenant,
      csv(["VQLONG1,VQLONG1,GABINETE LARGO,GENERICO,PZA,100.00,MXN,70.00,8,CEDIS_MTY,14/12/2026"]),
      "long-base",
    );
    await writeCatalogRefreshSettings(tenant.distributor_id, {
      email_loading_enabled: true,
      approved_senders: ["catalogo@norte.demo"],
      catalog_inbound_email: defaultCatalogInboundEmail(tenant.distributor_id),
    });
    const longName = `${"a".repeat(130)}.csv`;
    const jumped = [HEADER, "VQLONG1,VQLONG1,GABINETE LARGO,GENERICO,PZA,160.00,MXN,70.00,8,CEDIS_MTY,20/12/2026"].join(
      "\n",
    );
    const response = await emailPost(
      postmarkCatalog({
        to: defaultCatalogInboundEmail(tenant.distributor_id),
        from: "catalogo@norte.demo",
        csv: jumped,
        messageId: "<catalog-long-name@test>",
        filename: longName,
      }),
    );
    expect(response.status).toBe(200);
    const pending = await readCatalogRefreshPending(tenant.distributor_id);
    expect(pending).not.toBeNull();
    expect(pending!.filename.length).toBeGreaterThan(0);
    expect(pending!.filename.length).toBeLessThanOrEqual(120);
    expect(pending!.filename.endsWith(".csv")).toBe(true);
  });

  it("returns 400 when PATCH /api/catalog/refresh receives malformed JSON", async () => {
    const response = await refreshPatch(
      new Request("http://voltquote.test/api/catalog/refresh", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: "{bad",
      }),
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(body.error.message).toMatch(/válidos/);
  });

  it("shows price and stock age on a quote when they pass the allowed limit", async () => {
    const tenant = await sandboxTenant();
    await commitCatalogUpload(
      tenant,
      csv(["VQAGE1,VQAGE1,GABINETE VIEJO,GENERICO,PZA,40.00,MXN,20.00,4,CEDIS_MTY,01/10/2026"]),
      "age-1",
    );
    const created = await createRfq(tenant, { pasted_text: "VQAGE1" }, "rfq-age-1");
    const workspace = await getWorkspace(tenant, created.rfq.id);
    const line = workspace.quote_lines.find((entry) => entry.matched_sku_id === "VQAGE1");
    expect(line?.price_stale).toBe(true);
    expect(line?.price_age_hours).toBeGreaterThan(48);
  });
});

function multipart(url: string, filename: string, bytes: Buffer, extraHeaders: Record<string, string> = {}) {
  const boundary = "----voltquoteRefresh";
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const body = Buffer.concat([head, bytes, tail]);
  return new Request(url, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}`, ...extraHeaders },
    body,
    duplex: "half",
  } as RequestInit);
}
