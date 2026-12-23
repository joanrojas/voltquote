#!/usr/bin/env node
/**
 * Copy workspace_snapshot into the RLS row tables, then compare.
 * The app keeps using workspace_snapshot. Each tenant is copied under
 * voltquote_app with app.distributor_id set.
 *
 * Usage:
 *   node scripts/copy-workspace-rows.mjs
 *   node scripts/copy-workspace-rows.mjs --distributor-id <uuid>
 *   node scripts/copy-workspace-rows.mjs --compare-only
 *
 * Requires DATABASE_URL. Does not write workspace_snapshot.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";

const { Client } = pg;
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

const ROW_TABLES = [
  "workspace_customer",
  "workspace_quote",
  "workspace_quote_line",
  "workspace_audit_event",
  "workspace_state",
  "workspace_lost_sale",
];

const SUPABASE_HOST = /(^|\.)supabase\.(co|com)\.?$/i;
const URL_SSL_PARAMS = ["sslmode", "ssl", "sslrootcert", "uselibpqcompat"];

export function parseArgs(argv) {
  const args = { distributorId: null, compareOnly: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg === "--compare-only") args.compareOnly = true;
    else if (arg === "--distributor-id") {
      const value = argv[++i];
      if (!value || value.startsWith("-")) {
        throw new Error("--distributor-id requires a distributor UUID");
      }
      args.distributorId = value;
    } else throw new Error(`unknown argument: ${arg}`);
  }
  return args;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function snapshotEntries(payload, key) {
  const raw = payload?.[key];
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => {
    if (Array.isArray(entry) && entry.length >= 2) return [String(entry[0]), entry[1]];
    return [String(entry?.id ?? entry?.key ?? ""), entry];
  });
}

function jsonText(value) {
  return JSON.stringify(value ?? null);
}

function storedText(value) {
  if (value === null || value === undefined) return null;
  return String(value);
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function sameJson(left, right) {
  return canonicalJson(left) === canonicalJson(right);
}

function moneyKey(value) {
  return storedText(value) ?? "";
}

function urlParams(url) {
  const start = url.indexOf("?");
  return new URLSearchParams(start < 0 ? "" : url.slice(start + 1));
}

function loadSupabaseCa() {
  const source = readFileSync(join(repoRoot, "src/lib/supabase-ca.ts"), "utf8");
  const match = source.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/);
  if (!match) throw new Error("Supabase CA certificate is missing");
  return `${match[0]}\n`;
}

function explicitCa(params) {
  const inline = process.env.DATABASE_CA_CERT?.trim();
  if (inline) return inline.replace(/\\n/g, "\n");
  const path = process.env.PGSSLROOTCERT?.trim() || params.get("sslrootcert");
  if (!path) return undefined;
  return readFileSync(path, "utf8");
}

/** Same TLS rules as src/lib/store.ts poolConfigForUrl. */
export function clientConfigForUrl(url) {
  const params = urlParams(url);
  let host = params.get("host") ?? "";
  if (!host) {
    try {
      host = new URL(url).hostname;
    } catch {
      host = "";
    }
  }
  const sslmode = (params.get("sslmode") ?? process.env.PGSSLMODE ?? "").toLowerCase();
  const supabase = SUPABASE_HOST.test(host);
  if (sslmode === "disable" && !supabase) return { connectionString: url };
  const hosted =
    supabase ||
    /neon\.tech|amazonaws\.com/i.test(host) ||
    ["require", "verify-ca", "verify-full", "prefer"].includes(sslmode);
  if (!hosted) return { connectionString: url };
  const ca = explicitCa(params) ?? (supabase ? loadSupabaseCa() : undefined);
  const ssl = ca ? { rejectUnauthorized: true, ca } : { rejectUnauthorized: true };
  for (const name of URL_SSL_PARAMS) params.delete(name);
  const base = url.split("?")[0];
  const query = params.toString();
  return { connectionString: query ? `${base}?${query}` : base, ssl };
}

export function expectedFromSnapshot(distributorId, payload) {
  const customers = snapshotEntries(payload, "customers").map(([, customer]) => customer);
  const quotes = snapshotEntries(payload, "rfqs").map(([, stored]) => stored);
  const audit = asArray(payload?.audit);
  const lostSales = asArray(payload?.lostSaleEvents);
  const goldenIndex = snapshotEntries(payload, "goldenIndex");
  const idempotency = snapshotEntries(payload, "idempotency");
  const lines = [];
  for (const stored of quotes) {
    for (const line of asArray(stored?.quote_lines)) {
      lines.push({ stored, line });
    }
  }
  const workspace = {
    folioSeq: payload?.folioSeq ?? 1,
    seeded: Boolean(payload?.seeded),
    customersSeeded: Boolean(payload?.customersSeeded),
    revision: payload?.revision ?? 0,
    goldenIndex,
    idempotency,
    lostSaleEvents: lostSales,
  };
  return { distributorId, customers, quotes, lines, audit, lostSales, goldenIndex, idempotency, workspace };
}

export function formatComparisonReport(report) {
  const lines = [];
  for (const tenant of report.tenants) {
    lines.push(`tenant ${tenant.distributor_id}`);
    lines.push(
      `counts quotes=${tenant.counts.quotes} lines=${tenant.counts.lines} customers=${tenant.counts.customers} audit=${tenant.counts.audit} lost_sales=${tenant.counts.lost_sales} golden=${tenant.counts.golden} idempotency=${tenant.counts.idempotency}`,
    );
    lines.push(
      `workspace folio_seq=${tenant.workspace.folioSeq} seeded=${tenant.workspace.seeded} customers_seeded=${tenant.workspace.customersSeeded} revision=${tenant.workspace.revision}`,
    );
    for (const quote of tenant.quotes) {
      lines.push(
        `quote ${quote.folio} rfq=${quote.rfq_id} lines=${quote.line_count} subtotal=${quote.subtotal} iva=${quote.iva_amount} grand_total=${quote.grand_total}`,
      );
    }
  }
  if (report.differences.length === 0) {
    lines.push("comparison: match");
  } else {
    lines.push("comparison: difference");
    for (const difference of report.differences) lines.push(`- ${difference}`);
  }
  return `${lines.join("\n")}\n`;
}

async function withTenant(client, distributorId, fn) {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL ROLE voltquote_app");
    await client.query("SELECT set_config('app.distributor_id', $1, true)", [distributorId]);
    const result = await fn();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function discoverTenants(client, distributorId) {
  if (distributorId) return [distributorId];
  const role = await client.query("SELECT current_user AS role, rolsuper FROM pg_roles WHERE rolname = current_user");
  const current = role.rows[0];
  if (current?.role === "voltquote_app" || current?.rolsuper === false) {
    const visible = await client.query(
      `SELECT distributor_id::text AS distributor_id
         FROM workspace_snapshot
        WHERE snapshot_key = 'default'`,
    );
    if (visible.rows.length === 0) {
      throw new Error("distributor-id is required when the copy cannot list every tenant");
    }
  }
  const result = await client.query(
    `SELECT distributor_id::text AS distributor_id
       FROM workspace_snapshot
      WHERE snapshot_key = 'default'
      ORDER BY distributor_id`,
  );
  if (result.rows.length === 0 && current?.role === "voltquote_app") {
    throw new Error("distributor-id is required when the copy cannot list every tenant");
  }
  return result.rows.map((row) => row.distributor_id);
}

async function loadTenantSnapshot(client, distributorId) {
  const result = await client.query(
    `SELECT distributor_id::text AS distributor_id, payload
       FROM workspace_snapshot
      WHERE snapshot_key = 'default' AND distributor_id = $1`,
    [distributorId],
  );
  return result.rows[0] ?? null;
}

async function upsertCustomer(client, distributorId, customer) {
  await client.query(
    `INSERT INTO workspace_customer (
       distributor_id, id, erp_customer_id, commercial_name, rfc, commercial_terms,
       default_discount_pct, contact_name, whatsapp_phone, email, segment, price_list_code,
       brand_discounts, credit_status, payment_terms_days, created_at, source, payload
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10, $11, $12,
       $13::jsonb, $14, $15, $16, $17, $18::jsonb
     )
     ON CONFLICT (distributor_id, id) DO UPDATE SET
       erp_customer_id = EXCLUDED.erp_customer_id,
       commercial_name = EXCLUDED.commercial_name,
       rfc = EXCLUDED.rfc,
       commercial_terms = EXCLUDED.commercial_terms,
       default_discount_pct = EXCLUDED.default_discount_pct,
       contact_name = EXCLUDED.contact_name,
       whatsapp_phone = EXCLUDED.whatsapp_phone,
       email = EXCLUDED.email,
       segment = EXCLUDED.segment,
       price_list_code = EXCLUDED.price_list_code,
       brand_discounts = EXCLUDED.brand_discounts,
       credit_status = EXCLUDED.credit_status,
       payment_terms_days = EXCLUDED.payment_terms_days,
       created_at = EXCLUDED.created_at,
       source = EXCLUDED.source,
       payload = EXCLUDED.payload`,
    [
      distributorId,
      customer.id,
      customer.erp_customer_id,
      customer.commercial_name,
      customer.rfc ?? null,
      customer.commercial_terms,
      storedText(customer.default_discount_pct),
      customer.contact_name ?? null,
      customer.whatsapp_phone ?? null,
      customer.email ?? null,
      customer.segment,
      customer.price_list_code,
      jsonText(customer.brand_discounts ?? {}),
      customer.credit_status,
      customer.payment_terms_days,
      customer.created_at,
      customer.source,
      jsonText(customer),
    ],
  );
}

async function upsertQuote(client, distributorId, stored) {
  const rfq = stored.rfq ?? {};
  const quote = stored.quote ?? {};
  const quoteLines = asArray(stored.quote_lines);
  await client.query(
    `INSERT INTO workspace_quote (
       distributor_id, rfq_id, quote_id, customer_id, assigned_user_id, channel, rfq_status,
       source_files, raw_message, received_at, folio, version, revision, currency, fx_rate_applied,
       subtotal, iva_amount, grand_total, overall_margin_pct, valid_until, quote_status,
       approved_by_user_id, approved_at, pdf_url, erp_export_url, loss_reason, title, project_name,
       golden_rfq_id, source_preview, credit_hold_ack, sent_at, rfq_lines, revisions, line_count, payload
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7,
       $8::jsonb, $9, $10, $11, $12, $13, $14, $15,
       $16, $17, $18, $19, $20, $21,
       $22, $23, $24, $25, $26, $27, $28,
       $29, $30::jsonb, $31::jsonb, $32, $33::jsonb, $34::jsonb, $35, $36::jsonb
     )
     ON CONFLICT (distributor_id, rfq_id) DO UPDATE SET
       quote_id = EXCLUDED.quote_id,
       customer_id = EXCLUDED.customer_id,
       assigned_user_id = EXCLUDED.assigned_user_id,
       channel = EXCLUDED.channel,
       rfq_status = EXCLUDED.rfq_status,
       source_files = EXCLUDED.source_files,
       raw_message = EXCLUDED.raw_message,
       received_at = EXCLUDED.received_at,
       folio = EXCLUDED.folio,
       version = EXCLUDED.version,
       revision = EXCLUDED.revision,
       currency = EXCLUDED.currency,
       fx_rate_applied = EXCLUDED.fx_rate_applied,
       subtotal = EXCLUDED.subtotal,
       iva_amount = EXCLUDED.iva_amount,
       grand_total = EXCLUDED.grand_total,
       overall_margin_pct = EXCLUDED.overall_margin_pct,
       valid_until = EXCLUDED.valid_until,
       quote_status = EXCLUDED.quote_status,
       approved_by_user_id = EXCLUDED.approved_by_user_id,
       approved_at = EXCLUDED.approved_at,
       pdf_url = EXCLUDED.pdf_url,
       erp_export_url = EXCLUDED.erp_export_url,
       loss_reason = EXCLUDED.loss_reason,
       title = EXCLUDED.title,
       project_name = EXCLUDED.project_name,
       golden_rfq_id = EXCLUDED.golden_rfq_id,
       source_preview = EXCLUDED.source_preview,
       credit_hold_ack = EXCLUDED.credit_hold_ack,
       sent_at = EXCLUDED.sent_at,
       rfq_lines = EXCLUDED.rfq_lines,
       revisions = EXCLUDED.revisions,
       line_count = EXCLUDED.line_count,
       payload = EXCLUDED.payload`,
    [
      distributorId,
      rfq.id,
      quote.id,
      rfq.customer_id ?? null,
      rfq.assigned_user_id ?? null,
      rfq.channel,
      rfq.status,
      jsonText(rfq.source_files ?? []),
      rfq.raw_message ?? null,
      rfq.received_at,
      quote.folio,
      quote.version,
      stored.revision ?? 1,
      quote.currency,
      storedText(quote.fx_rate_applied),
      storedText(quote.subtotal),
      storedText(quote.iva_amount),
      storedText(quote.grand_total),
      storedText(quote.overall_margin_pct),
      quote.valid_until,
      quote.status,
      quote.approved_by_user_id ?? null,
      quote.approved_at ?? null,
      quote.pdf_url ?? null,
      quote.erp_export_url ?? null,
      quote.loss_reason ?? null,
      stored.title ?? null,
      stored.project_name ?? null,
      stored.golden_rfq_id ?? null,
      jsonText(stored.source_preview ?? {}),
      stored.credit_hold_ack == null ? null : jsonText(stored.credit_hold_ack),
      stored.sent_at ?? null,
      jsonText(stored.rfq_lines ?? []),
      jsonText(stored.revisions ?? []),
      quoteLines.length,
      jsonText(stored),
    ],
  );
}

async function upsertLine(client, distributorId, stored, line) {
  await client.query(
    `INSERT INTO workspace_quote_line (
       distributor_id, id, rfq_id, quote_id, rfq_line_id, line_number, matched_sku_id, match_type,
       traffic_light, flags, quoted_qty, quoted_uom, unit_list_price, discount_pct, unit_net_price,
       unit_cost, line_total, line_margin_pct, status_override, raw_text, requested_qty, requested_uom,
       payload
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8,
       $9, $10::jsonb, $11, $12, $13, $14, $15,
       $16, $17, $18, $19, $20, $21, $22,
       $23::jsonb
     )
     ON CONFLICT (distributor_id, id) DO UPDATE SET
       rfq_id = EXCLUDED.rfq_id,
       quote_id = EXCLUDED.quote_id,
       rfq_line_id = EXCLUDED.rfq_line_id,
       line_number = EXCLUDED.line_number,
       matched_sku_id = EXCLUDED.matched_sku_id,
       match_type = EXCLUDED.match_type,
       traffic_light = EXCLUDED.traffic_light,
       flags = EXCLUDED.flags,
       quoted_qty = EXCLUDED.quoted_qty,
       quoted_uom = EXCLUDED.quoted_uom,
       unit_list_price = EXCLUDED.unit_list_price,
       discount_pct = EXCLUDED.discount_pct,
       unit_net_price = EXCLUDED.unit_net_price,
       unit_cost = EXCLUDED.unit_cost,
       line_total = EXCLUDED.line_total,
       line_margin_pct = EXCLUDED.line_margin_pct,
       status_override = EXCLUDED.status_override,
       raw_text = EXCLUDED.raw_text,
       requested_qty = EXCLUDED.requested_qty,
       requested_uom = EXCLUDED.requested_uom,
       payload = EXCLUDED.payload`,
    [
      distributorId,
      line.id,
      stored.rfq.id,
      line.quote_id ?? stored.quote.id,
      line.rfq_line_id,
      line.line_number,
      line.matched_sku_id ?? null,
      line.match_type,
      line.traffic_light,
      jsonText(line.flags ?? []),
      storedText(line.quoted_qty),
      line.quoted_uom,
      storedText(line.unit_list_price),
      storedText(line.discount_pct),
      storedText(line.unit_net_price),
      storedText(line.unit_cost),
      storedText(line.line_total),
      storedText(line.line_margin_pct),
      line.status_override,
      line.raw_text,
      storedText(line.requested_qty),
      line.requested_uom,
      jsonText(line),
    ],
  );
}

async function insertAudit(client, distributorId, event) {
  await client.query(
    `INSERT INTO workspace_audit_event (
       distributor_id, id, user_id, actor_id, entity_type, entity_id, action, payload, created_at, event
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10::jsonb
     )
     ON CONFLICT (distributor_id, id) DO NOTHING`,
    [
      distributorId,
      event.id,
      event.user_id ?? null,
      event.actor_id ?? null,
      event.entity_type,
      event.entity_id,
      event.action,
      jsonText(event.payload ?? {}),
      event.created_at,
      jsonText(event),
    ],
  );
}

async function upsertLostSale(client, distributorId, event) {
  await client.query(
    `INSERT INTO workspace_lost_sale (
       distributor_id, id, rfq_id, quote_id, line_id, sku_code, reason, competitor_price_centavos,
       note, lost_amount_centavos, actor_id, recorded_at, scope, brand, family, buyer_key, buyer_name, payload
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8,
       $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::jsonb
     )
     ON CONFLICT (distributor_id, id) DO UPDATE SET
       rfq_id = EXCLUDED.rfq_id,
       quote_id = EXCLUDED.quote_id,
       line_id = EXCLUDED.line_id,
       sku_code = EXCLUDED.sku_code,
       reason = EXCLUDED.reason,
       competitor_price_centavos = EXCLUDED.competitor_price_centavos,
       note = EXCLUDED.note,
       lost_amount_centavos = EXCLUDED.lost_amount_centavos,
       actor_id = EXCLUDED.actor_id,
       recorded_at = EXCLUDED.recorded_at,
       scope = EXCLUDED.scope,
       brand = EXCLUDED.brand,
       family = EXCLUDED.family,
       buyer_key = EXCLUDED.buyer_key,
       buyer_name = EXCLUDED.buyer_name,
       payload = EXCLUDED.payload`,
    [
      distributorId,
      event.id,
      event.rfq_id,
      event.quote_id,
      event.line_id ?? null,
      event.sku_code,
      event.reason,
      event.competitor_price_centavos ?? null,
      event.note ?? null,
      event.lost_amount_centavos,
      event.actor_id,
      event.recorded_at,
      event.scope,
      event.brand ?? null,
      event.family ?? null,
      event.buyer_key,
      event.buyer_name,
      jsonText(event),
    ],
  );
}

async function upsertWorkspaceState(client, distributorId, expected) {
  const payload = {
    folioSeq: expected.workspace.folioSeq,
    seeded: expected.workspace.seeded,
    customersSeeded: expected.workspace.customersSeeded,
    revision: expected.workspace.revision,
    goldenIndex: expected.goldenIndex,
    idempotency: expected.idempotency,
  };
  await client.query(
    `INSERT INTO workspace_state (
       distributor_id, folio_seq, seeded, customers_seeded, revision, golden_index, idempotency, payload
     ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb)
     ON CONFLICT (distributor_id) DO UPDATE SET
       folio_seq = EXCLUDED.folio_seq,
       seeded = EXCLUDED.seeded,
       customers_seeded = EXCLUDED.customers_seeded,
       revision = EXCLUDED.revision,
       golden_index = EXCLUDED.golden_index,
       idempotency = EXCLUDED.idempotency,
       payload = EXCLUDED.payload`,
    [
      distributorId,
      expected.workspace.folioSeq,
      expected.workspace.seeded,
      expected.workspace.customersSeeded,
      expected.workspace.revision,
      jsonText(expected.goldenIndex),
      jsonText(expected.idempotency),
      jsonText(payload),
    ],
  );
}

async function deleteMissing(client, distributorId, table, idColumn, ids, idType = "uuid") {
  if (ids.length === 0) {
    await client.query(`DELETE FROM ${table} WHERE distributor_id = $1`, [distributorId]);
    return;
  }
  await client.query(
    `DELETE FROM ${table}
      WHERE distributor_id = $1
        AND NOT (${idColumn} = ANY($2::${idType}[]))`,
    [distributorId, ids],
  );
}

async function copyOneTenant(client, distributorId) {
  return withTenant(client, distributorId, async () => {
    const snapshot = await loadTenantSnapshot(client, distributorId);
    if (!snapshot) {
      throw new Error(`${distributorId} has no workspace_snapshot`);
    }
    const expected = expectedFromSnapshot(distributorId, snapshot.payload);
    const notes = [];
    // Drop superseded line/quote/customer rows before upserts. A revision keeps
    // rfq_id and line_number but assigns new quote_line ids, so inserting first
    // would hit UNIQUE (distributor_id, rfq_id, line_number).
    await deleteMissing(
      client,
      distributorId,
      "workspace_quote_line",
      "id",
      expected.lines.map(({ line }) => line.id),
    );
    await deleteMissing(
      client,
      distributorId,
      "workspace_quote",
      "rfq_id",
      expected.quotes.map((stored) => stored.rfq.id),
    );
    await deleteMissing(
      client,
      distributorId,
      "workspace_customer",
      "id",
      expected.customers.map((customer) => customer.id),
      "text",
    );
    await deleteMissing(
      client,
      distributorId,
      "workspace_lost_sale",
      "id",
      expected.lostSales.map((event) => event.id),
    );
    for (const customer of expected.customers) {
      await upsertCustomer(client, distributorId, customer);
    }
    for (const stored of expected.quotes) {
      await upsertQuote(client, distributorId, stored);
      for (const line of asArray(stored.quote_lines)) {
        await upsertLine(client, distributorId, stored, line);
      }
    }
    for (const event of expected.audit) {
      await insertAudit(client, distributorId, event);
      const existing = await client.query(
        `SELECT event FROM workspace_audit_event WHERE distributor_id = $1 AND id = $2`,
        [distributorId, event.id],
      );
      if (existing.rows[0] && !sameJson(event, existing.rows[0].event)) {
        notes.push(`${distributorId} audit ${event.id} already exists with a different payload`);
      }
    }
    const staleAudit = await client.query(
      `SELECT id::text AS id FROM workspace_audit_event WHERE distributor_id = $1`,
      [distributorId],
    );
    const snapshotAuditIds = new Set(expected.audit.map((event) => event.id));
    for (const row of staleAudit.rows) {
      if (!snapshotAuditIds.has(row.id)) {
        notes.push(`${distributorId} audit ${row.id} is append-only and was left in place`);
      }
    }
    for (const event of expected.lostSales) {
      await upsertLostSale(client, distributorId, event);
    }
    await upsertWorkspaceState(client, distributorId, expected);
    return { distributorId, copied: true, notes };
  });
}

export async function copyWorkspaceRows(client, options = {}) {
  const tenants = await discoverTenants(client, options.distributorId ?? null);
  const notes = [];
  for (const distributorId of tenants) {
    const result = await copyOneTenant(client, distributorId);
    notes.push(...(result.notes ?? []));
  }
  return { tenants, notes };
}

async function tableCounts(client, distributorId) {
  const counts = {};
  for (const [key, table] of [
    ["quotes", "workspace_quote"],
    ["lines", "workspace_quote_line"],
    ["customers", "workspace_customer"],
    ["audit", "workspace_audit_event"],
    ["lost_sales", "workspace_lost_sale"],
  ]) {
    const result = await client.query(
      `SELECT count(*)::int AS n FROM ${table} WHERE distributor_id = $1`,
      [distributorId],
    );
    counts[key] = result.rows[0].n;
  }
  return counts;
}

async function compareOneTenant(client, distributorId, differences) {
  return withTenant(client, distributorId, async () => {
    const snapshot = await loadTenantSnapshot(client, distributorId);
    if (!snapshot) {
      differences.push(`${distributorId} missing workspace_snapshot`);
      return null;
    }
    const expected = expectedFromSnapshot(distributorId, snapshot.payload);
    const counts = await tableCounts(client, distributorId);
    const tenantQuotes = [];

    if (counts.quotes !== expected.quotes.length) {
      differences.push(`${distributorId} quote count snapshot=${expected.quotes.length} tables=${counts.quotes}`);
    }
    if (counts.lines !== expected.lines.length) {
      differences.push(`${distributorId} line count snapshot=${expected.lines.length} tables=${counts.lines}`);
    }
    if (counts.customers !== expected.customers.length) {
      differences.push(
        `${distributorId} customer count snapshot=${expected.customers.length} tables=${counts.customers}`,
      );
    }
    if (counts.audit !== expected.audit.length) {
      differences.push(`${distributorId} audit count snapshot=${expected.audit.length} tables=${counts.audit}`);
    }
    if (counts.lost_sales !== expected.lostSales.length) {
      differences.push(
        `${distributorId} lost sale count snapshot=${expected.lostSales.length} tables=${counts.lost_sales}`,
      );
    }

    const quoteRows = await client.query(
      `SELECT rfq_id::text AS rfq_id, folio, line_count, subtotal::text AS subtotal,
              iva_amount::text AS iva_amount, grand_total::text AS grand_total, payload
         FROM workspace_quote
        WHERE distributor_id = $1
        ORDER BY folio, rfq_id`,
      [distributorId],
    );
    const quoteByRfq = new Map(quoteRows.rows.map((row) => [row.rfq_id, row]));

    for (const stored of expected.quotes) {
      const rfqId = stored.rfq.id;
      const lineCount = asArray(stored.quote_lines).length;
      tenantQuotes.push({
        rfq_id: rfqId,
        folio: stored.quote.folio,
        line_count: lineCount,
        subtotal: moneyKey(stored.quote.subtotal),
        iva_amount: moneyKey(stored.quote.iva_amount),
        grand_total: moneyKey(stored.quote.grand_total),
      });
      const row = quoteByRfq.get(rfqId);
      if (!row) {
        differences.push(`${distributorId} missing quote ${stored.quote.folio} rfq=${rfqId}`);
        continue;
      }
      if (row.line_count !== lineCount) {
        differences.push(
          `${distributorId} ${stored.quote.folio} line_count snapshot=${lineCount} tables=${row.line_count}`,
        );
      }
      for (const field of ["subtotal", "iva_amount", "grand_total"]) {
        if (!sameMoney(stored.quote[field], row[field])) {
          differences.push(
            `${distributorId} ${stored.quote.folio} ${field} snapshot=${moneyKey(stored.quote[field])} tables=${row[field]}`,
          );
        }
      }
      if (!sameJson(stored, row.payload)) {
        differences.push(`${distributorId} ${stored.quote.folio} payload differs from workspace_snapshot`);
      }
    }

    for (const row of quoteRows.rows) {
      if (!expected.quotes.some((stored) => stored.rfq.id === row.rfq_id)) {
        differences.push(`${distributorId} extra quote ${row.folio} rfq=${row.rfq_id}`);
      }
    }

    const customerRows = await client.query(
      `SELECT id::text AS id, payload FROM workspace_customer WHERE distributor_id = $1`,
      [distributorId],
    );
    const customerById = new Map(customerRows.rows.map((row) => [row.id, row.payload]));
    for (const customer of expected.customers) {
      const payload = customerById.get(customer.id);
      if (!payload) differences.push(`${distributorId} missing customer ${customer.id}`);
      else if (!sameJson(customer, payload)) {
        differences.push(`${distributorId} customer ${customer.id} payload differs`);
      }
    }

    const lineRows = await client.query(
      `SELECT id::text AS id, payload FROM workspace_quote_line WHERE distributor_id = $1`,
      [distributorId],
    );
    const lineById = new Map(lineRows.rows.map((row) => [row.id, row.payload]));
    for (const { line } of expected.lines) {
      const payload = lineById.get(line.id);
      if (!payload) differences.push(`${distributorId} missing line ${line.id}`);
      else if (!sameJson(line, payload)) {
        differences.push(`${distributorId} line ${line.id} payload differs`);
      }
    }

    const auditRows = await client.query(
      `SELECT id::text AS id, event FROM workspace_audit_event WHERE distributor_id = $1`,
      [distributorId],
    );
    const auditById = new Map(auditRows.rows.map((row) => [row.id, row.event]));
    for (const event of expected.audit) {
      const payload = auditById.get(event.id);
      if (!payload) differences.push(`${distributorId} missing audit ${event.id}`);
      else if (!sameJson(event, payload)) {
        differences.push(`${distributorId} audit ${event.id} payload differs`);
      }
    }
    for (const row of auditRows.rows) {
      if (!expected.audit.some((event) => event.id === row.id)) {
        differences.push(`${distributorId} extra append-only audit ${row.id}`);
      }
    }

    const lostRows = await client.query(
      `SELECT id::text AS id, payload FROM workspace_lost_sale WHERE distributor_id = $1`,
      [distributorId],
    );
    const lostById = new Map(lostRows.rows.map((row) => [row.id, row.payload]));
    for (const event of expected.lostSales) {
      const payload = lostById.get(event.id);
      if (!payload) differences.push(`${distributorId} missing lost sale ${event.id}`);
      else if (!sameJson(event, payload)) {
        differences.push(`${distributorId} lost sale ${event.id} payload differs`);
      }
    }

    const stateRows = await client.query(
      `SELECT folio_seq, seeded, customers_seeded, revision, golden_index, idempotency, payload
         FROM workspace_state WHERE distributor_id = $1`,
      [distributorId],
    );
    const state = stateRows.rows[0];
    if (!state) {
      differences.push(`${distributorId} missing workspace_state`);
    } else {
      if (Number(state.folio_seq) !== Number(expected.workspace.folioSeq)) {
        differences.push(
          `${distributorId} folio_seq snapshot=${expected.workspace.folioSeq} tables=${state.folio_seq}`,
        );
      }
      if (Boolean(state.seeded) !== expected.workspace.seeded) {
        differences.push(`${distributorId} seeded snapshot=${expected.workspace.seeded} tables=${state.seeded}`);
      }
      if (Boolean(state.customers_seeded) !== expected.workspace.customersSeeded) {
        differences.push(
          `${distributorId} customers_seeded snapshot=${expected.workspace.customersSeeded} tables=${state.customers_seeded}`,
        );
      }
      if (Number(state.revision) !== Number(expected.workspace.revision)) {
        differences.push(
          `${distributorId} workspace revision snapshot=${expected.workspace.revision} tables=${state.revision}`,
        );
      }
      if (!sameJson(expected.goldenIndex, state.golden_index)) {
        differences.push(`${distributorId} goldenIndex differs`);
      }
      if (!sameJson(expected.idempotency, state.idempotency)) {
        differences.push(`${distributorId} idempotency differs`);
      }
    }

    return {
      distributor_id: distributorId,
      counts: {
        quotes: expected.quotes.length,
        lines: expected.lines.length,
        customers: expected.customers.length,
        audit: expected.audit.length,
        lost_sales: expected.lostSales.length,
        golden: expected.goldenIndex.length,
        idempotency: expected.idempotency.length,
      },
      workspace: expected.workspace,
      quotes: tenantQuotes.sort((a, b) => a.folio.localeCompare(b.folio) || a.rfq_id.localeCompare(b.rfq_id)),
    };
  });
}

export async function compareWorkspaceRows(client, options = {}) {
  const tenantIds = await discoverTenants(client, options.distributorId ?? null);
  const differences = [];
  const tenants = [];
  for (const distributorId of tenantIds) {
    const tenant = await compareOneTenant(client, distributorId, differences);
    if (tenant) tenants.push(tenant);
  }
  return { tenants, differences, tables: ROW_TABLES };
}

function sameMoney(snapshotValue, tableText) {
  const left = moneyKey(snapshotValue);
  const right = storedText(tableText) ?? "";
  if (left === right) return true;
  return normalizeDecimalText(left) === normalizeDecimalText(right);
}

function normalizeDecimalText(value) {
  const text = String(value).trim();
  if (!text) return "";
  const negative = text.startsWith("-");
  const unsigned = negative ? text.slice(1) : text;
  const [wholeRaw, fractionRaw = ""] = unsigned.split(".");
  const whole = wholeRaw.replace(/^0+(?=\d)/, "") || "0";
  const fraction = fractionRaw.replace(/0+$/, "");
  const body = fraction ? `${whole}.${fraction}` : whole;
  return negative && body !== "0" ? `-${body}` : body;
}

export async function connectCopyClient(databaseUrl = process.env.DATABASE_URL?.trim()) {
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  const client = new Client(clientConfigForUrl(databaseUrl));
  await client.connect();
  return client;
}

export async function runCopyAndCompare(options = {}) {
  const client = await connectCopyClient();
  try {
    if (!options.compareOnly) {
      await copyWorkspaceRows(client, options);
    }
    const report = await compareWorkspaceRows(client, options);
    const output = formatComparisonReport(report);
    if (report.differences.length > 0) {
      const error = new Error("workspace row comparison found differences");
      error.report = report;
      error.output = output;
      throw error;
    }
    return { report, output };
  } finally {
    await client.end();
  }
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(`Usage:
  node scripts/copy-workspace-rows.mjs
  node scripts/copy-workspace-rows.mjs --distributor-id <uuid>
  node scripts/copy-workspace-rows.mjs --compare-only`);
    return 0;
  }
  try {
    const { output } = await runCopyAndCompare(args);
    process.stdout.write(output);
    return 0;
  } catch (error) {
    if (error && typeof error === "object" && "output" in error) {
      process.stdout.write(String(error.output));
    }
    console.error(error instanceof Error ? error.message : error);
    return 1;
  }
}

const invokedDirectly = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
if (invokedDirectly) {
  process.exitCode = await main();
}
