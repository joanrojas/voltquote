import { D } from "@voltquote/pricing";
import type { ColumnMappingProfileConfig } from "@voltquote/schema";
import { isCopperPriceStale } from "../normalizers.js";
import type { LiveCatalog, RowIssue } from "../ingest/types.js";
import { parseTier1File } from "./parser.js";

export interface Tier1Preview {
  detected_encoding: string;
  detected_delimiter: string;
  total_rows: number;
  valid_rows: number;
  error_rows: number;
  warning_rows: number;
  diff_summary: {
    new_skus: number;
    updated_skus: number;
    unchanged_skus: number;
    deactivated_skus: number;
    price_jumps_gt_25pct: number;
    stale_copper_skus: number;
    uom_anomalies: number;
  };
  sample_canonical_rows: {
    skus: unknown[];
    prices: unknown[];
    stock: unknown[];
    customers: unknown[];
  };
  errors: RowIssue[];
  warnings: RowIssue[];
  error_report_csv: string;
  requires_confirmation: boolean;
}

export async function previewTier1(args: {
  bytes: Buffer;
  filename: string;
  profile: ColumnMappingProfileConfig;
  live: LiveCatalog;
  copper_ttl_hours: number;
  now: Date;
  fileDateIso?: string;
}): Promise<Tier1Preview> {
  const parsed = await parseTier1File({
    bytes: args.bytes,
    filename: args.filename,
    profile: args.profile,
    fileDateIso: args.fileDateIso,
  });

  let new_skus = 0;
  let updated_skus = 0;
  let unchanged_skus = 0;
  for (const sku of parsed.skus) {
    const prev = args.live.skus.get(sku.erp_sku_id);
    if (!prev) new_skus++;
    else if (prev.raw_description === sku.raw_description && prev.selling_uom === sku.selling_uom) unchanged_skus++;
    else updated_skus++;
  }
  const incoming = new Set(parsed.skus.map((s) => s.erp_sku_id));
  let deactivated_skus = 0;
  for (const [id, sku] of args.live.skus) {
    if (sku.is_active && !incoming.has(id)) deactivated_skus++;
  }

  let price_jumps_gt_25pct = 0;
  let stale_copper_skus = 0;
  for (const price of parsed.prices) {
    const prev = args.live.prices.get(`${price.erp_sku_id}::${price.price_list_code}`);
    if (prev && D(prev.list_price).gt(0)) {
      const jump = D(price.list_price).minus(prev.list_price).abs().div(prev.list_price);
      if (jump.gt("0.25")) price_jumps_gt_25pct++;
    }
    const sku = parsed.skus.find((s) => s.erp_sku_id === price.erp_sku_id);
    if (
      sku &&
      isCopperPriceStale({
        is_copper_indexed: sku.is_copper_indexed,
        price_updated_at: price.price_updated_at,
        now: args.now,
        copper_ttl_hours: args.copper_ttl_hours,
      })
    ) {
      stale_copper_skus++;
    }
  }

  const uom_anomalies = parsed.warnings.filter((w) => w.error_code === "UOM_MISMATCH_SUSPECTED").length;
  const error_report_csv = toErrorCsv([...parsed.errors, ...parsed.warnings]);
  const valid_rows = parsed.skus.length + parsed.customers.length;
  return {
    detected_encoding: parsed.sniff.encoding,
    detected_delimiter: parsed.sniff.delimiter,
    total_rows: valid_rows + parsed.errors.length,
    valid_rows,
    error_rows: parsed.errors.length,
    warning_rows: parsed.warnings.length,
    diff_summary: {
      new_skus,
      updated_skus,
      unchanged_skus,
      deactivated_skus,
      price_jumps_gt_25pct,
      stale_copper_skus,
      uom_anomalies,
    },
    sample_canonical_rows: {
      skus: parsed.skus.slice(0, 20),
      prices: parsed.prices.slice(0, 20),
      stock: parsed.stock.slice(0, 20),
      customers: parsed.customers.slice(0, 20),
    },
    errors: parsed.errors.slice(0, 200),
    warnings: parsed.warnings.slice(0, 200),
    error_report_csv,
    requires_confirmation: parsed.errors.length > 0 || price_jumps_gt_25pct > 0 || uom_anomalies > 0,
  };
}

export function toErrorCsv(rows: RowIssue[]): string {
  const header = "row_number,column,raw_value,error_code,message";
  const body = rows.map((r) =>
    [r.row_number, r.column, csvEscape(r.raw_value), r.error_code, csvEscape(r.message)].join(","),
  );
  return [header, ...body].join("\n") + "\n";
}

function csvEscape(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}
