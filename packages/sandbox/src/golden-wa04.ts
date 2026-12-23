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
import type { GoldenBuildInput } from "./golden.js";

const NOW = new Date("2026-12-20T12:00:00-06:00");

export type Wa04EvalChannel = "voice_transcript" | "handwritten_photo";

export interface Wa04GoldenRfq extends GoldenRfq {
  eval_channel: Wa04EvalChannel;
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

interface Template {
  id: string;
  title: string;
  eval_channel: Wa04EvalChannel;
  customer_erp_id: string;
  message: string;
  lines: DraftLine[];
}

export async function generateWa04GoldenRfqs(input: GoldenBuildInput): Promise<Wa04GoldenRfq[]> {
  const priceBySku = new Map(input.prices.map((p) => [p.erp_sku_id, p]));
  const stockBySku = groupStock(input.stock);
  const sku = (id: string) => must(findSku(input.skus, (s) => s.erp_sku_id === id));

  const qo20 = sku("QO120");
  const qo15 = sku("QO115");
  const qo230 = sku("QO230");
  const siemens20 = sku("Q120");
  const abb20 = sku("S201-20");
  const eaton20 = sku("BR120");
  const cableVkn12Rj = sku("VKN-THW12-RJ-RLL100");
  const cableCdx12NgM = sku("CDMX-THW12-NG-M");
  const cableCdx12Ng100 = sku("CDMX-THW12-NG-RLL100");
  const cableIusa10Az = sku("IUSA-THW10-AZ-RLL100");
  const cableCdx4Ng = sku("CDMX-THW4-NG-CAR1000");
  const cableCdx10Ng = sku("CDMX-THW10-NG-RLL100");
  const qod6 = sku("QOD6EMP");
  const poli34 = sku("POL-NJA-34");
  const poli12 = sku("POL-NJA-12");
  const poli2 = sku("POL-NJA-2");
  const pdg34 = sku("PDG-34");
  const contactLev = sku("LEV-DUP-COM-BLA");
  const gfci = sku("SQD-WD-GFCI-20-BLA");
  const apagador = sku("LEV-APAG-SEN-MAR");
  const fuseA6d = sku("MER-A6D-60");
  const fuseKtn = sku("BUS-KTN-R-60");
  const fuseFrs = sku("BUS-FRS-R-30");
  const mccb = sku("SQD-HDL3100");
  const gabinete = sku("GAB-NEMA1-303020");
  const ledT8 = sku("LED-T8-18W");
  const ledRef = sku("LED-REF-50W");
  const lc1d = sku("LC1D18-220");

  const templates: Template[] = [
    {
      id: "GOLD-VOICE-01",
      title: "Nota de voz mostrador pastillas y cable rojo",
      eval_channel: "voice_transcript",
      customer_erp_id: "CLI-0204",
      message: [
        "oye qué onda fíjate que me urge cotizar",
        "tres pastillas QO de veinte amperes",
        "también échame dos rollos de cien metros de cable del doce rojo Viakon porfa",
      ].join("\n"),
      lines: [
        line("tres pastillas QO de veinte amperes", 3, "PZA", qo20, {
          extra_flags: ["POLES_UNCONFIRMED"],
          notes: "polos no especificados",
        }),
        line("dos rollos de cien metros de cable del doce rojo Viakon", 2, "RLL100", cableVkn12Rj),
      ],
    },
    {
      id: "GOLD-VOICE-02",
      title: "Nota de voz acometida Condumex Santa Catarina",
      eval_channel: "voice_transcript",
      customer_erp_id: "CLI-0310",
      message: [
        "mira me urge cotizar para la nave",
        "cincuenta metros de cable del doce negro THW condu mex",
        "y un rollo de cable diez negro THW Condumex",
      ].join("\n"),
      lines: [
        line("cincuenta metros de cable del doce negro THW condu mex", 50, "M", cableCdx12NgM),
        line("un rollo de cable diez negro THW Condumex", 1, "RLL100", cableCdx10Ng),
      ],
    },
    {
      id: "GOLD-VOICE-03",
      title: "Nota de voz ASR pastillas y poliducto",
      eval_channel: "voice_transcript",
      customer_erp_id: "CLI-0482",
      message: [
        "qué onda ingeniero",
        "échame tres pastillas cuo veinte Square D",
        "también cincuenta metros de poliducto naranja de tres cuartos",
        "y diez contactos duplex comercial Leviton blanco",
      ].join("\n"),
      lines: [
        line("tres pastillas cuo veinte Square D", 3, "PZA", qo20, { extra_flags: ["POLES_UNCONFIRMED"] }),
        line("cincuenta metros de poliducto naranja de tres cuartos", 50, "M", poli34),
        line("diez contactos duplex comercial Leviton blanco", 10, "PZA", contactLev),
      ],
    },
    {
      id: "GOLD-VOICE-04",
      title: "Nota de voz carrete y corte por metro",
      eval_channel: "voice_transcript",
      customer_erp_id: "CLI-0550",
      message: [
        "fíjate que ocupo",
        "un carrete de mil metros de cable cuatro negro THW Condumex",
        "también cuarenta metros de cable del doce negro THW Condumex",
        "y veinte metros del doce rojo viacon",
      ].join("\n"),
      lines: [
        line("un carrete de mil metros de cable cuatro negro THW Condumex", 1, "CAR1000", cableCdx4Ng),
        line("cuarenta metros de cable del doce negro THW Condumex", 40, "M", cableCdx12NgM),
        line("veinte metros del doce rojo viacon", 20, "M", sku("VKN-THW12-RJ-M")),
      ],
    },
    {
      id: "GOLD-VOICE-05",
      title: "Nota de voz calibres de tubo pastilla y fusible",
      eval_channel: "voice_transcript",
      customer_erp_id: "CLI-0612",
      message: [
        "oye me cotizas",
        "treinta metros de poliducto del dos naranja",
        "cuatro pastillas QO 1P 20A Square D",
        "seis fusibles A6D 60A Mersen 600V",
        "ojo pastilla QO del 20 no es calibre y fusible del 60 tampoco",
      ].join("\n"),
      lines: [
        line("treinta metros de poliducto del dos naranja", 30, "M", poli2, {
          notes: "del 2 is conduit inches, not AWG",
        }),
        line("cuatro pastillas QO 1P 20A Square D", 4, "PZA", qo20),
        line("seis fusibles A6D 60A Mersen 600V", 6, "PZA", fuseA6d),
      ],
    },
    {
      id: "GOLD-VOICE-06",
      title: "Nota de voz tablero QO sin sustituir QP",
      eval_channel: "voice_transcript",
      customer_erp_id: "CLI-0708",
      message: [
        "mira si no hay QO veinte ponle tres pastillas Siemens QP un polo veinte amperes",
        "el tablero es QO enchufable no le metas QP ni SH200 ni BR",
      ].join("\n"),
      lines: [
        line("tres pastillas Siemens QP un polo veinte amperes", 3, "PZA", siemens20, {
          allow_equivalent: true,
          notes: "QP no es drop-in en tablero QO",
        }),
      ],
    },
    {
      id: "GOLD-VOICE-07",
      title: "Nota de voz canalización y alumbrado nave Apodaca",
      eval_channel: "voice_transcript",
      customer_erp_id: "CLI-0815",
      message: [
        "fíjate que para la nave ocupo",
        "veinte tramos tubo conduit pared delgada de tres cuartos",
        "diez luminarias LED T8 dieciocho watts",
        "dos gabinetes metalicos NEMA uno 303020",
        "también un centro de carga QOD seis empotrar",
      ].join("\n"),
      lines: [
        line("veinte tramos tubo conduit pared delgada de tres cuartos", 20, "TRM3M", pdg34),
        line("diez luminarias LED T8 dieciocho watts", 10, "PZA", ledT8),
        line("dos gabinetes metalicos NEMA uno 303020", 2, "PZA", gabinete),
        line("un centro de carga QOD seis empotrar", 1, "PZA", qod6),
      ],
    },
    {
      id: "GOLD-VOICE-08",
      title: "Nota de voz autocorrección IUSA y GFCI",
      eval_channel: "voice_transcript",
      customer_erp_id: "CLI-0101",
      message: [
        "oye este cable doce no perdón",
        "un rollo de cable diez azul THW IUSA",
        "también seis contactos GFCI veinte amperes Square D blanco",
        "y doce apagadores sencillos Leviton marfil",
      ].join("\n"),
      lines: [
        line("un rollo de cable diez azul THW IUSA", 1, "RLL100", cableIusa10Az),
        line("seis contactos GFCI veinte amperes Square D blanco", 6, "PZA", gfci),
        line("doce apagadores sencillos Leviton marfil", 12, "PZA", apagador),
      ],
    },
    {
      id: "GOLD-PHOTO-01",
      title: "Foto libreta obra nave industrial Apodaca",
      eval_channel: "handwritten_photo",
      customer_erp_id: "CLI-0550",
      message: [
        "Obra Nave Industrial Apodaca - Ing. Morales - 21/dic",
        "3 rll 100m cable 12 rojo THW Viakon",
        "15 pzs pastilla QO 1P 20A SQD",
        "50 mts poliducto naranja 3/4",
        "1 centro de carga QOD6 empotrar",
        "2 rllos cable 10 negro THW Condumex",
      ].join("\n"),
      lines: [
        line("3 rll 100m cable 12 rojo THW Viakon", 3, "RLL100", cableVkn12Rj),
        line("15 pzs pastilla QO 1P 20A SQD", 15, "PZA", qo20),
        line("50 mts poliducto naranja 3/4", 50, "M", poli34),
        line("1 centro de carga QOD6 empotrar", 1, "PZA", qod6),
        line("2 rllos cable 10 negro THW Condumex", 2, "RLL100", cableCdx10Ng),
      ],
    },
    {
      id: "GOLD-PHOTO-02",
      title: "Foto pizarrón OCR pastillas y calibre 1/0",
      eval_channel: "handwritten_photo",
      customer_erp_id: "CLI-0482",
      message: [
        "Lista materiales tablero planta Vallejo",
        "1) 8 pzas Q0120 SQD",
        "2) 4 pzas QO 2x30",
        "3) 1 car 1000m cable 1/O negro THW Condumex",
      ].join("\n"),
      lines: [
        line("8 pzas Q0120 SQD", 8, "PZA", qo20),
        line("4 pzas QO 2x30", 4, "PZA", qo230),
        line("1 car 1000m cable 1/O negro THW Condumex", 1, "CAR1000", sku("CDMX-THW1CERO-NG-CAR1000")),
      ],
    },
    {
      id: "GOLD-PHOTO-03",
      title: "Foto lista con precios tachados de mostrador",
      eval_channel: "handwritten_photo",
      customer_erp_id: "CLI-0204",
      message: [
        "Pedido mostrador Garza 21/dic",
        "2 rllos cable 12 negro THW Condumex ~ $180",
        "6 pastillas QO 1P 15A (aprox $1,500 mxn)",
        "10 contactos duplex comercial Leviton blanco $95",
      ].join("\n"),
      lines: [
        line("2 rllos cable 12 negro THW Condumex", 2, "RLL100", cableCdx12Ng100, {
          notes: "scribbled ~ $180 must be ignored",
        }),
        line("6 pastillas QO 1P 15A", 6, "PZA", qo15, {
          notes: "scribbled (aprox $1,500 mxn) must be ignored",
        }),
        line("10 contactos duplex comercial Leviton blanco", 10, "PZA", contactLev),
      ],
    },
    {
      id: "GOLD-PHOTO-04",
      title: "Foto lista con viñetas y separadores de obra",
      eval_channel: "handwritten_photo",
      customer_erp_id: "CLI-0310",
      message: [
        "Obra remodelacion Centro Apodaca",
        "• 30 mts poliducto naranja 1/2",
        "* 12 tramos tubo conduit pared delgada 3/4",
        "- 4 fusibles FRS-R 30A Bussmann 600V",
        "1. 2 contactores TeSys D 18A bobina 220V Square D",
      ].join("\n"),
      lines: [
        line("30 mts poliducto naranja 1/2", 30, "M", poli12),
        line("12 tramos tubo conduit pared delgada 3/4", 12, "TRM3M", pdg34),
        line("4 fusibles FRS-R 30A Bussmann 600V", 4, "PZA", fuseFrs),
        line("2 contactores TeSys D 18A bobina 220V Square D", 2, "PZA", lc1d),
      ],
    },
    {
      id: "GOLD-PHOTO-05",
      title: "Foto BOM MCCB y fusibles 600V 250V",
      eval_channel: "handwritten_photo",
      customer_erp_id: "CLI-0708",
      message: [
        "CCM bombas Escobedo - Ing. Salinas",
        "1 pza interruptor caja moldeada PowerPact 3P 100A SQD",
        "6 pzs fusible A6D 60A Mersen 600V",
        "4 pzas fusible KTN-R 60A Bussmann 250V",
      ].join("\n"),
      lines: [
        line("1 pza interruptor caja moldeada PowerPact 3P 100A SQD", 1, "PZA", mccb),
        line("6 pzs fusible A6D 60A Mersen 600V", 6, "PZA", fuseA6d),
        line("4 pzas fusible KTN-R 60A Bussmann 250V", 4, "PZA", fuseKtn),
      ],
    },
    {
      id: "GOLD-PHOTO-06",
      title: "Foto dispositivos y canaleta nave Guadalupe",
      eval_channel: "handwritten_photo",
      customer_erp_id: "CLI-0612",
      message: [
        "Material electrico Guadalupe",
        "20 pzas contacto duplex industrial Legrand gris",
        "8 pzas apagador sencillo Leviton marfil",
        "6 tramos canaleta 25x16 blanca Leviton",
      ].join("\n"),
      lines: [
        line("20 pzas contacto duplex industrial Legrand gris", 20, "PZA", sku("LEG-DUP-IND-GRI")),
        line("8 pzas apagador sencillo Leviton marfil", 8, "PZA", apagador),
        line("6 tramos canaleta 25x16 blanca Leviton", 6, "TRM3M", sku("LEV-CAN-25X16-BLA")),
      ],
    },
    {
      id: "GOLD-PHOTO-07",
      title: "Foto alumbrado y gabinete sucursal Guadalajara",
      eval_channel: "handwritten_photo",
      customer_erp_id: "CLI-0815",
      message: [
        "Alumbrado nave GDL 21/dic",
        "12 luminarias LED T8 18W",
        "4 reflectores LED 50W",
        "1 gabinete metalico NEMA 1 303020",
        "THW-LS #12 negro Condumex 2 rllos",
      ].join("\n"),
      lines: [
        line("12 luminarias LED T8 18W", 12, "PZA", ledT8),
        line("4 reflectores LED 50W", 4, "PZA", ledRef),
        line("1 gabinete metalico NEMA 1 303020", 1, "PZA", gabinete),
        line("THW-LS #12 negro Condumex 2 rllos", 2, "RLL100", cableCdx12Ng100),
      ],
    },
    {
      id: "GOLD-PHOTO-08",
      title: "Foto lista mixta con montaje inseguro tachado",
      eval_channel: "handwritten_photo",
      customer_erp_id: "CLI-0900",
      message: [
        "Tablero QO oficinas San Pedro - Ing. Morales",
        "5 pzas pastilla QO 1P 20A Square D ~ $210",
        "NO USAR QP / SH200 / BR en este tablero",
        "3 pzas pastilla Siemens QP 1P 20A",
        "2 pzas pastilla ABB SH200 1P 20A",
        "2 pzas pastilla Eaton BR 1P 20A",
      ].join("\n"),
      lines: [
        line("5 pzas pastilla QO 1P 20A Square D", 5, "PZA", qo20),
        line("3 pzas pastilla Siemens QP 1P 20A", 3, "PZA", siemens20, {
          allow_equivalent: true,
          notes: "QP no entra en tablero QO",
        }),
        line("2 pzas pastilla ABB SH200 1P 20A", 2, "PZA", abb20, {
          allow_equivalent: true,
          notes: "SH200 riel DIN no entra en QO",
        }),
        line("2 pzas pastilla Eaton BR 1P 20A", 2, "PZA", eaton20, {
          allow_equivalent: true,
          notes: "BR no entra en tablero QO",
        }),
      ],
    },
  ];

  const rfqs: Wa04GoldenRfq[] = [];
  for (const tpl of templates) {
    const goldenLines: GoldenRfqLine[] = [];
    const priced: PricedLine[] = [];
    const customer =
      input.customers.find((c) => c.erp_customer_id === tpl.customer_erp_id) ??
      input.customers.find((c) => c.erp_customer_id === "CLI-0482")!;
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
    rfqs.push({
      id: tpl.id,
      title: tpl.title,
      channel: "WHATSAPP",
      source_kind: "WHATSAPP_TEXT",
      customer_erp_id: customer.erp_customer_id,
      raw_message: tpl.message,
      lines: goldenLines,
      expected_subtotal: totals.subtotal,
      expected_iva: totals.iva_amount,
      expected_grand_total: totals.grand_total,
      eval_channel: tpl.eval_channel,
    });
  }

  assertWa04GoldenSuite(rfqs, input.skus, input.customers);
  return rfqs;
}

export function assertWa04GoldenSuite(
  rfqs: Wa04GoldenRfq[],
  skus: CatalogSku[],
  customers: CanonicalCustomerRecord[],
): void {
  if (rfqs.length < 12 || rfqs.length > 16) {
    throw new Error(`WA-04 Golden suite needs 12–16 RFQs, got ${rfqs.length}`);
  }
  const voice = rfqs.filter((r) => r.eval_channel === "voice_transcript");
  const photo = rfqs.filter((r) => r.eval_channel === "handwritten_photo");
  if (voice.length < 6 || photo.length < 6) {
    throw new Error(`WA-04 suite must cover both voice and handwritten channels`);
  }
  const lineCount = rfqs.reduce((n, r) => n + r.lines.length, 0);
  if (lineCount < 50 || lineCount > 70) {
    throw new Error(`WA-04 Golden suite needs 50–70 gold lines, got ${lineCount}`);
  }
  const skuIds = new Set(skus.map((s) => s.erp_sku_id));
  const customerIds = new Set(customers.map((c) => c.erp_customer_id));
  const buyerVisible = /tramp|trap/i;
  for (const rfq of rfqs) {
    if (buyerVisible.test(rfq.title)) {
      throw new Error(`Buyer-visible WA-04 title contains scaffolding: ${rfq.id}`);
    }
    if (!customerIds.has(rfq.customer_erp_id)) {
      throw new Error(`WA-04 RFQ ${rfq.id} references unknown customer ${rfq.customer_erp_id}`);
    }
    for (const line of rfq.lines) {
      if (line.expected_erp_sku_id && !skuIds.has(line.expected_erp_sku_id)) {
        throw new Error(`WA-04 RFQ ${rfq.id} references unknown SKU ${line.expected_erp_sku_id}`);
      }
    }
  }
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
  if (!value) throw new Error("Sandbox catalog missing a required WA-04 Golden RFQ SKU");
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
