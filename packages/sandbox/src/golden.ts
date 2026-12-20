import type {
  CanonicalCustomerRecord,
  CanonicalPriceRecord,
  CanonicalStockRecord,
  GoldenRfq,
  GoldenRfqLine,
  QuoteLineFlag,
  TrafficLight,
} from "@voltquote/schema";
import { DEFAULT_FX_USD_MXN } from "@voltquote/schema";
import { priceLine, priceQuote, type PricedLine } from "@voltquote/pricing";
import { findSku, type CatalogSku } from "./catalog.js";
import { writeMessyBomExcel } from "./excel.js";
import { join } from "node:path";

const NOW = new Date("2026-12-20T12:00:00-06:00");

export interface GoldenBuildInput {
  outDir: string;
  skus: CatalogSku[];
  prices: CanonicalPriceRecord[];
  stock: CanonicalStockRecord[];
  customers: CanonicalCustomerRecord[];
}

interface DraftLine {
  raw_text: string;
  requested_qty: number;
  requested_uom: string;
  sku: CatalogSku | null;
  allow_equivalent: boolean;
  force_light?: TrafficLight;
  extra_flags?: QuoteLineFlag[];
  notes?: string;
}

export async function generateGoldenRfqs(input: GoldenBuildInput): Promise<GoldenRfq[]> {
  const priceBySku = new Map(input.prices.map((p) => [p.erp_sku_id, p]));
  const stockBySku = groupStock(input.stock);
  const defaultCustomer = input.customers.find((c) => c.erp_customer_id === "CLI-0482")!;
  const rfqs: GoldenRfq[] = [];

  const qo20 = must(findSku(input.skus, (s) => s.manufacturer_part_number === "QO120"));
  const qo230 = must(findSku(input.skus, (s) => s.manufacturer_part_number === "QO230"));
  const siemens20 = must(findSku(input.skus, (s) => s.manufacturer_part_number === "Q120"));
  const cableVkn12Rj = must(
    findSku(
      input.skus,
      (s) =>
        s.brand_raw === "VIAKON" &&
        s.structured_specs.gauge_awg === "12" &&
        s.structured_specs.color === "rojo" &&
        s.selling_uom === "RLL100" &&
        (s.structured_specs.insulation ?? "").includes("THW"),
    ),
  );
  const cableCdx12NgM = must(
    findSku(
      input.skus,
      (s) =>
        s.brand_raw === "CONDUMEX" &&
        s.structured_specs.gauge_awg === "12" &&
        s.structured_specs.color === "negro" &&
        s.selling_uom === "M",
    ),
  );
  const cableCdx12Ng100 = must(
    findSku(
      input.skus,
      (s) =>
        s.brand_raw === "CONDUMEX" &&
        s.structured_specs.gauge_awg === "12" &&
        s.structured_specs.color === "negro" &&
        s.selling_uom === "RLL100" &&
        (s.structured_specs.insulation ?? "").includes("THW"),
    ),
  );
  const qod6 = must(findSku(input.skus, (s) => s.erp_sku_id === "QOD6EMP"));
  const poli34 = must(findSku(input.skus, (s) => s.erp_sku_id === "POL-NJA-34"));
  const contactLev = must(
    findSku(input.skus, (s) => s.erp_sku_id === "LEV-DUP-COM-BLA"),
  );
  const canaleta = must(findSku(input.skus, (s) => s.erp_sku_id === "LEV-CAN-25X16-BLA"));
  const mccb = must(findSku(input.skus, (s) => s.erp_sku_id === "SQD-HDL3100"));
  const staleCable = pickStaleCable(input.skus, priceBySku);
  const oosBreaker = pickOos(input.skus, stockBySku, (s) => s.category === "breaker");

  const templates: Array<{
    id: string;
    title: string;
    kind: GoldenRfq["source_kind"];
    channel: GoldenRfq["channel"];
    lines: DraftLine[];
    message?: string;
    customer_erp_id?: string;
  }> = [];

  // 20 WhatsApp slang RFQs
  const waSeeds: Array<{ title: string; lines: DraftLine[]; message: string }> = [
    wa("Pastillas QO mostrador", [
      line("3 pastillas QO de 20", 3, "PZA", qo20, { extra_flags: ["POLES_UNCONFIRMED"], notes: "polos no especificados" }),
      line("2 rollos cable 12 rojo THW Viakon", 2, "RLL100", cableVkn12Rj),
    ]),
    wa("Cable 12 THW rojo", [
      line("cable 12 THW rojo viakon 2 rollos", 2, "RLL100", cableVkn12Rj),
      line("1 centro de carga QOD6 empotrar", 1, "PZA", qod6),
    ]),
    wa("Poliducto 3/4", [
      line("50m poliducto naranja 3/4", 50, "M", poli34),
      line("10 contactos duplex polarizado grado comercial Leviton blanco", 10, "PZA", contactLev),
    ]),
    wa("Tablerista mix", [
      line("6 pastillas QO 2x30", 6, "PZA", qo230),
      line("100 m cable 12 negro THW Condumex", 100, "M", cableCdx12NgM),
      line("canaleta con adhesivo 25x16 blanca 4 tramos", 4, "TRM3M", canaleta),
    ]),
    wa("UoM trap rollos vs metros", [
      line("250 metros de cable cal 12 negro THW Condumex rollo", 250, "M", cableCdx12Ng100, {
        notes: "UoM trap: meters requested, SKU sold as RLL100",
      }),
    ]),
  ];

  for (let i = 0; i < 20; i++) {
    const seed = waSeeds[i % waSeeds.length]!;
    templates.push({
      id: `GOLD-WA-${String(i + 1).padStart(2, "0")}`,
      title: `${seed.title} #${i + 1}`,
      kind: "WHATSAPP_TEXT",
      channel: "WHATSAPP",
      lines: seed.lines,
      message: seed.message,
    });
  }

  // 20 Excel BOMs
  for (let i = 0; i < 20; i++) {
    const lines: DraftLine[] = [
      line(`INT TERM QO 1P 20A SQD`, 4 + (i % 5), "PZA", qo20),
      line(`CAB CU THW-LS CAL 12 RJ R/100M VIAKON 600V`, 1 + (i % 3), "RLL100", cableVkn12Rj),
      line(`CENTRO CARGA QOD 6P EMPOTRAR SQD`, 1, "PZA", qod6),
      line(`POLIDUCTO NARANJA 3/4 IN`, 30 + i, "M", poli34),
      line(`CONTACTO DUPLEX POLARIZADO GRADO COMERCIAL BLANCO LEVITON`, 8, "PZA", contactLev),
    ];
    if (i % 4 === 0) {
      lines.push(line(`INT TERM CAJA MOLDEADA POWERPACT 3P 100A SQD 18KA`, 1, "PZA", mccb));
    }
    templates.push({
      id: `GOLD-XL-${String(i + 1).padStart(2, "0")}`,
      title: `BOM Excel obra ${i + 1}`,
      kind: "EXCEL",
      channel: "WEB",
      lines,
    });
  }

  // 15 trap / ambiguous / OOS / stale / equivalent RFQs
  templates.push({
    id: "GOLD-TRAP-01",
    title: "UoM 100x trap 100 metros rollo",
    kind: "WHATSAPP_TEXT",
    channel: "WHATSAPP",
    message: "cotízame 100 metros del cable 12 negro THW Condumex rollo 100m",
    lines: [
      line("100 metros del cable 12 negro THW Condumex rollo 100m", 100, "M", cableCdx12Ng100, {
        notes: "Must quote 1 × RLL100, never 100 × roll price",
      }),
    ],
  });
  templates.push({
    id: "GOLD-TRAP-02",
    title: "Cobre desactualizado",
    kind: "WHATSAPP_TEXT",
    channel: "WHATSAPP",
    message: `necesito 2 ${staleCable.raw_description}`,
    lines: [line(`2 ${staleCable.raw_description}`, 2, staleCable.selling_uom, staleCable)],
  });
  templates.push({
    id: "GOLD-TRAP-03",
    title: "Ambiguo interruptor principal",
    kind: "WHATSAPP_TEXT",
    channel: "WHATSAPP",
    message: "ocupo un interruptor principal para el tablero",
    lines: [
      line("interruptor principal", 1, "PZA", null, {
        force_light: "RED",
        notes: "Sin amperaje ni polos — unmatched",
      }),
    ],
  });
  templates.push({
    id: "GOLD-TRAP-04",
    title: "Pastilla Siemens QP no entra en QO",
    kind: "WHATSAPP_TEXT",
    channel: "WHATSAPP",
    message: "si no hay QO 20A ponle una Siemens QP de 20",
    lines: [
      line("pastilla Siemens QP 1P 20A", 3, "PZA", siemens20, {
        allow_equivalent: true,
        notes: "QP no es drop-in en tablero QO",
      }),
    ],
  });
  templates.push({
    id: "GOLD-TRAP-05",
    title: "SKU sin existencia",
    kind: "EXCEL",
    channel: "WEB",
    lines: [
      line(oosBreaker.raw_description, 2, "PZA", oosBreaker, {
        allow_equivalent: true,
        notes: "Zero stock — Red unless equivalent confirmed",
      }),
    ],
  });

  for (let i = 6; i <= 15; i++) {
    templates.push({
      id: `GOLD-TRAP-${String(i).padStart(2, "0")}`,
      title: `Trampa mixta ${i}`,
      kind: i % 2 === 0 ? "EXCEL" : "WHATSAPP_TEXT",
      channel: i % 2 === 0 ? "WEB" : "WHATSAPP",
      message:
        i % 2 === 0
          ? undefined
          : `échame:\n3 pastillitas QO de 20\n50m de poliducto 3/4\ncable 12 rojo THW`,
      lines: [
        line("3 pastillitas QO de 20", 3, "PZA", qo20, { extra_flags: ["POLES_UNCONFIRMED"] }),
        line("50m de poliducto 3/4", 50, "M", poli34),
        line("cable 12 rojo THW", 1, "RLL100", cableVkn12Rj, {
          extra_flags: ["MISSING_SPEC"],
          notes: "marca no especificada",
        }),
      ],
    });
  }

  templates.push({
    id: "GOLD-TRAP-16",
    title: "Margen bajo piso — cuenta precio especial",
    kind: "WHATSAPP_TEXT",
    channel: "WHATSAPP",
    customer_erp_id: "CLI-0900",
    message: "cotízame 3 pastillas QO 1P 20A Square D",
    lines: [line("3 pastillas QO 1P 20A Square D", 3, "PZA", qo20)],
  });

  for (const tpl of templates) {
    const goldenLines: GoldenRfqLine[] = [];
    const priced: PricedLine[] = [];
    const customer =
      input.customers.find((c) => c.erp_customer_id === (tpl.customer_erp_id ?? defaultCustomer.erp_customer_id)) ??
      defaultCustomer;
    tpl.lines.forEach((draft, idx) => {
      const lineNumber = idx + 1;
      if (!draft.sku) {
        goldenLines.push({
          line_number: lineNumber,
          raw_text: draft.raw_text,
          requested_qty: draft.requested_qty,
          requested_uom: draft.requested_uom,
          expected_erp_sku_id: null,
          expected_selling_uom: null,
          expected_quoted_qty: null,
          expected_traffic_light: "RED",
          expected_flags: [],
          allow_equivalent: false,
          notes: draft.notes,
        });
        return;
      }
      const price = priceBySku.get(draft.sku.erp_sku_id)!;
      const stock = stockBySku.get(draft.sku.erp_sku_id) ?? [];
      const result = priceLine(
        {
          sku: draft.sku,
          price,
          customer,
          stock,
          requested_qty: draft.requested_qty,
          requested_uom: draft.requested_uom,
          category: draft.sku.category,
          match_confidence: draft.extra_flags?.includes("MISSING_SPEC") ? 0.8 : 0.95,
          match_type: "EXACT",
          extra_flags: draft.extra_flags,
        },
        { fx_usd_mxn: DEFAULT_FX_USD_MXN, now: NOW, copper_ttl_hours: 48 },
      );
      priced.push(result);
      goldenLines.push({
        line_number: lineNumber,
        raw_text: draft.raw_text,
        requested_qty: draft.requested_qty,
        requested_uom: draft.requested_uom,
        expected_erp_sku_id: draft.sku.erp_sku_id,
        expected_selling_uom: result.quoted_uom,
        expected_quoted_qty: result.quoted_qty,
        expected_traffic_light: draft.force_light ?? result.traffic_light,
        expected_flags: result.flags,
        allow_equivalent: draft.allow_equivalent,
        notes: draft.notes,
      });
    });

    const totals = priceQuote(priced, { fx_usd_mxn: DEFAULT_FX_USD_MXN, now: NOW });
    let excel_path: string | undefined;
    if (tpl.kind === "EXCEL") {
      excel_path = join("golden_rfqs", `${tpl.id}.xlsx`);
      await writeMessyBomExcel(
        join(input.outDir, excel_path),
        tpl.title,
        tpl.lines.map((l, i) => ({
          partida: i + 1,
          cantidad: l.requested_qty,
          um: l.requested_uom,
          descripcion: l.raw_text,
        })),
      );
    }

    rfqs.push({
      id: tpl.id,
      title: tpl.title,
      channel: tpl.channel,
      source_kind: tpl.kind,
      customer_erp_id: customer.erp_customer_id,
      raw_message:
        tpl.message ??
        tpl.lines.map((l) => l.raw_text).join("\n"),
      excel_path,
      lines: goldenLines,
      expected_subtotal: totals.subtotal,
      expected_iva: totals.iva_amount,
      expected_grand_total: totals.grand_total,
    });
  }

  if (rfqs.length < 50) {
    throw new Error(`Need 50+ golden RFQs, got ${rfqs.length}`);
  }
  return rfqs;
}

function wa(title: string, lines: DraftLine[]) {
  return {
    title,
    lines,
    message: `Buen día, me cotizan porfa:\n${lines.map((l) => l.raw_text).join("\n")}\ngracias`,
  };
}

function line(
  raw_text: string,
  requested_qty: number,
  requested_uom: string,
  sku: CatalogSku | null,
  extra: Partial<DraftLine> = {},
): DraftLine {
  return {
    raw_text,
    requested_qty,
    requested_uom,
    sku,
    allow_equivalent: extra.allow_equivalent ?? false,
    force_light: extra.force_light,
    extra_flags: extra.extra_flags,
    notes: extra.notes,
  };
}

function must<T>(value: T | undefined): T {
  if (!value) throw new Error("Sandbox catalog missing a required Golden RFQ SKU");
  return value;
}

function groupStock(stock: CanonicalStockRecord[]): Map<string, CanonicalStockRecord[]> {
  const map = new Map<string, CanonicalStockRecord[]>();
  for (const row of stock) {
    const list = map.get(row.erp_sku_id) ?? [];
    list.push(row);
    map.set(row.erp_sku_id, list);
  }
  return map;
}

function pickStaleCable(
  skus: CatalogSku[],
  prices: Map<string, CanonicalPriceRecord>,
): CatalogSku {
  const stale = skus.find((s) => {
    if (!s.is_copper_indexed || /-DUP\d+$/.test(s.erp_sku_id)) return false;
    const p = prices.get(s.erp_sku_id);
    return p?.price_updated_at.startsWith("2026-12-14");
  });
  return must(stale);
}

function pickOos(
  skus: CatalogSku[],
  stock: Map<string, CanonicalStockRecord[]>,
  pred: (s: CatalogSku) => boolean,
): CatalogSku {
  const hit = skus.find((s) => {
    if (/-DUP\d+$/.test(s.erp_sku_id) || !pred(s)) return false;
    const rows = stock.get(s.erp_sku_id) ?? [];
    return rows.every((r) => r.qty_available <= 0);
  });
  if (hit) return hit;
  // Fallback: first matching SKU (generate.ts also forces one OOS breaker).
  return must(skus.find((s) => !/-DUP\d+$/.test(s.erp_sku_id) && pred(s)));
}
