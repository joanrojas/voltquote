#!/usr/bin/env node
/**
 * Copy quotes, lines, customers, and audit events from workspace_snapshot
 * into the RLS row tables, then compare. The app keeps using workspace_snapshot.
 *
 * Usage:
 *   node scripts/copy-workspace-rows.mjs
 *   node scripts/copy-workspace-rows.mjs --distributor-id <uuid>
 *   node scripts/copy-workspace-rows.mjs --compare-only
 *
 * Requires DATABASE_URL. Does not write workspace_snapshot.
 */
import { pathToFileURL } from "node:url";
import pg from "pg";

const { Client } = pg;

const ROW_TABLES = [
  "workspace_customer",
  "workspace_quote",
  "workspace_quote_line",
  "workspace_audit_event",
];

export function parseArgs(argv) {
  const args = { distributorId: null, compareOnly: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg === "--compare-only") args.compareOnly = true;
    else if (arg === "--distributor-id") args.distributorId = argv[++i] ?? null;
    else throw new Error(`unknown argument: ${arg}`);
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
    return [String(entry?.id ?? ""), entry];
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

export function expectedFromSnapshot(distributorId, payload) {
  const customers = snapshotEntries(payload, "customers").map(([, customer]) => customer);
  const quotes = snapshotEntries(payload, "rfqs").map(([, stored]) => stored);
  const audit = asArray(payload?.audit);
  const lines = [];
  for (const stored of quotes) {
    for (const line of asArray(stored?.quote_lines)) {
      lines.push({ stored, line });
    }
  }
  return { distributorId, customers, quotes, lines, audit };
}

export function formatComparisonReport(report) {
  const lines = [];
  for (const tenant of report.tenants) {
    lines.push(`tenant ${tenant.distributor_id}`);
    lines.push(
      `counts quotes=${tenant.counts.quotes} lines=${tenant.counts.lines} customers=${tenant.counts.customers} audit=${tenant.counts.audit}`,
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

async function loadSnapshots(client, distributorId) {
  const result = distributorId
    ? await client.query(
        `SELECT distributor_id::text AS distributor_id, payload
           FROM workspace_snapshot
          WHERE snapshot_key = 'default' AND distributor_id = $1
          ORDER BY distributor_id`,
        [distributorId],
      )
    : await client.query(
        `SELECT distributor_id::text AS distributor_id, payload
           FROM workspace_snapshot
          WHERE snapshot_key = 'default'
          ORDER BY distributor_id`,
      );
  return result.rows;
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

async function upsertAudit(client, distributorId, event) {
  await client.query(
    `INSERT INTO workspace_audit_event (
       distributor_id, id, user_id, actor_id, entity_type, entity_id, action, payload, created_at, event
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10::jsonb
     )
     ON CONFLICT (distributor_id, id) DO UPDATE SET
       user_id = EXCLUDED.user_id,
       actor_id = EXCLUDED.actor_id,
       entity_type = EXCLUDED.entity_type,
       entity_id = EXCLUDED.entity_id,
       action = EXCLUDED.action,
       payload = EXCLUDED.payload,
       created_at = EXCLUDED.created_at,
       event = EXCLUDED.event`,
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

export async function copyWorkspaceRows(client, options = {}) {
  const snapshots = await loadSnapshots(client, options.distributorId ?? null);
  await client.query("BEGIN");
  try {
    for (const snapshot of snapshots) {
      const expected = expectedFromSnapshot(snapshot.distributor_id, snapshot.payload);
      for (const customer of expected.customers) {
        await upsertCustomer(client, expected.distributorId, customer);
      }
      for (const stored of expected.quotes) {
        await upsertQuote(client, expected.distributorId, stored);
        for (const line of asArray(stored.quote_lines)) {
          await upsertLine(client, expected.distributorId, stored, line);
        }
      }
      for (const event of expected.audit) {
        await upsertAudit(client, expected.distributorId, event);
      }
      await deleteMissing(
        client,
        expected.distributorId,
        "workspace_quote_line",
        "id",
        expected.lines.map(({ line }) => line.id),
      );
      await deleteMissing(
        client,
        expected.distributorId,
        "workspace_quote",
        "rfq_id",
        expected.quotes.map((stored) => stored.rfq.id),
      );
      await deleteMissing(
        client,
        expected.distributorId,
        "workspace_customer",
        "id",
        expected.customers.map((customer) => customer.id),
        "text",
      );
      await deleteMissing(
        client,
        expected.distributorId,
        "workspace_audit_event",
        "id",
        expected.audit.map((event) => event.id),
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  return { tenants: snapshots.map((row) => row.distributor_id) };
}

async function tableCounts(client, distributorId) {
  const counts = {};
  for (const [key, table] of [
    ["quotes", "workspace_quote"],
    ["lines", "workspace_quote_line"],
    ["customers", "workspace_customer"],
    ["audit", "workspace_audit_event"],
  ]) {
    const result = await client.query(
      `SELECT count(*)::int AS n FROM ${table} WHERE distributor_id = $1`,
      [distributorId],
    );
    counts[key] = result.rows[0].n;
  }
  return counts;
}

export async function compareWorkspaceRows(client, options = {}) {
  const snapshots = await loadSnapshots(client, options.distributorId ?? null);
  const differences = [];
  const tenants = [];

  for (const snapshot of snapshots) {
    const expected = expectedFromSnapshot(snapshot.distributor_id, snapshot.payload);
    const counts = await tableCounts(client, expected.distributorId);
    const tenantQuotes = [];

    if (counts.quotes !== expected.quotes.length) {
      differences.push(
        `${expected.distributorId} quote count snapshot=${expected.quotes.length} tables=${counts.quotes}`,
      );
    }
    if (counts.lines !== expected.lines.length) {
      differences.push(
        `${expected.distributorId} line count snapshot=${expected.lines.length} tables=${counts.lines}`,
      );
    }
    if (counts.customers !== expected.customers.length) {
      differences.push(
        `${expected.distributorId} customer count snapshot=${expected.customers.length} tables=${counts.customers}`,
      );
    }
    if (counts.audit !== expected.audit.length) {
      differences.push(
        `${expected.distributorId} audit count snapshot=${expected.audit.length} tables=${counts.audit}`,
      );
    }

    const quoteRows = await client.query(
      `SELECT rfq_id::text AS rfq_id, folio, line_count, subtotal::text AS subtotal,
              iva_amount::text AS iva_amount, grand_total::text AS grand_total, payload
         FROM workspace_quote
        WHERE distributor_id = $1
        ORDER BY folio, rfq_id`,
      [expected.distributorId],
    );
    const quoteByRfq = new Map(quoteRows.rows.map((row) => [row.rfq_id, row]));

    for (const stored of expected.quotes) {
      const rfqId = stored.rfq.id;
      const lineCount = asArray(stored.quote_lines).length;
      const reportQuote = {
        rfq_id: rfqId,
        folio: stored.quote.folio,
        line_count: lineCount,
        subtotal: moneyKey(stored.quote.subtotal),
        iva_amount: moneyKey(stored.quote.iva_amount),
        grand_total: moneyKey(stored.quote.grand_total),
      };
      tenantQuotes.push(reportQuote);

      const row = quoteByRfq.get(rfqId);
      if (!row) {
        differences.push(`${expected.distributorId} missing quote ${stored.quote.folio} rfq=${rfqId}`);
        continue;
      }
      if (row.line_count !== lineCount) {
        differences.push(
          `${expected.distributorId} ${stored.quote.folio} line_count snapshot=${lineCount} tables=${row.line_count}`,
        );
      }
      for (const field of ["subtotal", "iva_amount", "grand_total"]) {
        if (!sameMoney(stored.quote[field], row[field])) {
          differences.push(
            `${expected.distributorId} ${stored.quote.folio} ${field} snapshot=${moneyKey(stored.quote[field])} tables=${row[field]}`,
          );
        }
      }
      if (!sameJson(stored, row.payload)) {
        differences.push(`${expected.distributorId} ${stored.quote.folio} payload differs from workspace_snapshot`);
      }
    }

    for (const row of quoteRows.rows) {
      if (!expected.quotes.some((stored) => stored.rfq.id === row.rfq_id)) {
        differences.push(`${expected.distributorId} extra quote ${row.folio} rfq=${row.rfq_id}`);
      }
    }

    const customerRows = await client.query(
      `SELECT id::text AS id, payload FROM workspace_customer WHERE distributor_id = $1`,
      [expected.distributorId],
    );
    const customerById = new Map(customerRows.rows.map((row) => [row.id, row.payload]));
    for (const customer of expected.customers) {
      const payload = customerById.get(customer.id);
      if (!payload) differences.push(`${expected.distributorId} missing customer ${customer.id}`);
      else if (!sameJson(customer, payload)) {
        differences.push(`${expected.distributorId} customer ${customer.id} payload differs`);
      }
    }

    const lineRows = await client.query(
      `SELECT id::text AS id, payload FROM workspace_quote_line WHERE distributor_id = $1`,
      [expected.distributorId],
    );
    const lineById = new Map(lineRows.rows.map((row) => [row.id, row.payload]));
    for (const { line } of expected.lines) {
      const payload = lineById.get(line.id);
      if (!payload) differences.push(`${expected.distributorId} missing line ${line.id}`);
      else if (!sameJson(line, payload)) {
        differences.push(`${expected.distributorId} line ${line.id} payload differs`);
      }
    }

    const auditRows = await client.query(
      `SELECT id::text AS id, event FROM workspace_audit_event WHERE distributor_id = $1`,
      [expected.distributorId],
    );
    const auditById = new Map(auditRows.rows.map((row) => [row.id, row.event]));
    for (const event of expected.audit) {
      const payload = auditById.get(event.id);
      if (!payload) differences.push(`${expected.distributorId} missing audit ${event.id}`);
      else if (!sameJson(event, payload)) {
        differences.push(`${expected.distributorId} audit ${event.id} payload differs`);
      }
    }

    tenants.push({
      distributor_id: expected.distributorId,
      counts: {
        quotes: expected.quotes.length,
        lines: expected.lines.length,
        customers: expected.customers.length,
        audit: expected.audit.length,
      },
      quotes: tenantQuotes.sort((a, b) => a.folio.localeCompare(b.folio) || a.rfq_id.localeCompare(b.rfq_id)),
    });
  }

  return { tenants, differences, tables: ROW_TABLES };
}

function sameMoney(snapshotValue, tableText) {
  const left = moneyKey(snapshotValue);
  const right = storedText(tableText) ?? "";
  if (left === right) return true;
  // NUMERIC may render 10.50 as 10.50 while JSON stores 10.5. Compare digit
  // strings without adding, subtracting, or applying tax.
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

export async function runCopyAndCompare(options = {}) {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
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
