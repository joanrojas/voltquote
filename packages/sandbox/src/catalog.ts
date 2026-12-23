import type {
  CanonicalPriceRecord,
  CanonicalSkuRecord,
  CanonicalStockRecord,
  SkuCategory,
  StructuredSpecs,
} from "@voltquote/schema";
import { Rng } from "./rng.js";

export const BRANCHES = [
  { branch_code: "CEDIS_MTY", branch_name: "CEDIS Monterrey" },
  { branch_code: "SUC_CDMX_VALLEJO", branch_name: "Sucursal CDMX Vallejo" },
  { branch_code: "SUC_GDL", branch_name: "Sucursal Guadalajara" },
] as const;

export interface CatalogSku extends CanonicalSkuRecord {
  category: SkuCategory;
  canonical_brand: string;
  structured_specs: StructuredSpecs;
}

export interface GeneratedCatalog {
  skus: CatalogSku[];
  prices: CanonicalPriceRecord[];
  stock: CanonicalStockRecord[];
  duplicateSkuIds: string[];
}

const SNAPSHOT_AT = "2026-12-20T08:00:00-06:00";
const FRESH_PRICE_AT = "2026-12-20T07:30:00-06:00";
const STALE_PRICE_AT = "2026-12-14T09:00:00-06:00"; // >48h before 2026-12-20

const CABLE_GAUGES = ["14", "12", "10", "8", "6", "4", "2", "1/0", "2/0", "3/0", "4/0"] as const;
const CABLE_COLORS = [
  { code: "NG", name: "negro" },
  { code: "RJ", name: "rojo" },
  { code: "BL", name: "blanco" },
  { code: "VD", name: "verde" },
  { code: "AZ", name: "azul" },
] as const;
const BREAKER_AMPS = [15, 20, 30, 40, 50, 60, 70, 100] as const;
const BREAKER_POLES = [1, 2, 3] as const;
/** 1P QO/QOB/QP/SH200/BR miniature breakers top out at 70 A; 100 A is 2P/3P or MCCB. */
const MAX_1P_MINIATURE_AMPS = 70;

/** UL fuse-class voltages. A6D/FRS-R/TRS-R/LPJ are 600 V; LPN-RK and KTN-R are 250 V. */
const FUSE_CLASS_VOLTAGE_V: Record<string, number> = {
  "FRS-R": 600,
  LPJ: 600,
  "KTN-R": 250,
  "LPN-RK": 250,
  "TRS-R": 600,
  A6D: 600,
};

/** "1/0" becomes "1CERO". "10" and "1-0" both read as 10 AWG once an MPN is stripped of separators. */
function gaugeIdToken(gauge: string): string {
  return gauge.replace("/0", "CERO");
}

interface BrandCable {
  brand_raw: string;
  canonical_brand: string;
  prefix: string;
  insulation: string;
  sat: string;
}

const CABLE_BRANDS: BrandCable[] = [
  {
    brand_raw: "CONDUMEX",
    canonical_brand: "Condumex",
    prefix: "CDMX",
    insulation: "THW-LS",
    sat: "26121636",
  },
  {
    brand_raw: "VIAKON",
    canonical_brand: "Viakon",
    prefix: "VKN",
    insulation: "THW-2-LS",
    sat: "26121636",
  },
  {
    brand_raw: "IUSA",
    canonical_brand: "IUSA",
    prefix: "IUSA",
    insulation: "THW-LS",
    sat: "26121636",
  },
];

interface BreakerFamily {
  brand_raw: string;
  canonical_brand: string;
  series: string;
  mount: string;
  busbar_family: string;
  mpnPrefix: string;
  kaic: number;
  voltage_v: number;
  usd: boolean;
}

const BREAKER_FAMILIES: BreakerFamily[] = [
  {
    brand_raw: "SQD",
    canonical_brand: "Schneider Electric / Square D",
    series: "QO",
    mount: "enchufable",
    busbar_family: "QO",
    mpnPrefix: "QO",
    kaic: 10,
    voltage_v: 120,
    usd: true,
  },
  {
    brand_raw: "SQD",
    canonical_brand: "Schneider Electric / Square D",
    series: "QOB",
    mount: "atornillable",
    busbar_family: "QOB",
    mpnPrefix: "QOB",
    kaic: 10,
    voltage_v: 120,
    usd: true,
  },
  {
    brand_raw: "SIEMENS",
    canonical_brand: "Siemens",
    series: "QP",
    mount: "enchufable",
    busbar_family: "QP",
    mpnPrefix: "Q",
    kaic: 10,
    voltage_v: 120,
    usd: true,
  },
  {
    brand_raw: "ABB",
    canonical_brand: "ABB",
    series: "SH200",
    mount: "riel_din",
    busbar_family: "DIN",
    mpnPrefix: "SH",
    kaic: 6,
    voltage_v: 240,
    usd: true,
  },
  {
    brand_raw: "EATON",
    canonical_brand: "Eaton",
    series: "BR",
    mount: "enchufable",
    busbar_family: "BR",
    mpnPrefix: "BR",
    kaic: 10,
    voltage_v: 120,
    usd: true,
  },
];

export function generateCatalog(rng: Rng, targetCount = 2500): GeneratedCatalog {
  const unique: CatalogSku[] = [];
  unique.push(...generateCables());
  unique.push(...generateBreakers());
  unique.push(...generateMccbs());
  unique.push(...generateLoadCenters());
  unique.push(...generateContactors());
  unique.push(...generateFuses());
  unique.push(...generateWiringDevices());
  unique.push(...generateConduit());
  unique.push(...generateEnclosuresAndLighting());

  // Fill remaining slots with conduit fittings and mounting hardware. Counter products take
  // the last slots, so every other SKU keeps its seeded price, stock and duplicate.
  const counter = generateCounterProducts();
  let filler = 0;
  while (unique.length < Math.floor(targetCount * 0.95) - counter.length) {
    unique.push(makeFillerSku(filler++));
  }
  unique.push(...counter);

  const duplicateTarget = targetCount - unique.length;
  const duplicates: CatalogSku[] = [];
  const duplicateSkuIds: string[] = [];
  const pool = rng.shuffle(unique).slice(0, Math.max(duplicateTarget, 0));
  const usedIds = new Set(unique.map((s) => s.erp_sku_id));
  for (let i = 0; i < duplicateTarget; i++) {
    const src = pool[i % pool.length]!;
    const erp_sku_id = realisticDuplicateId(src, i, usedIds);
    usedIds.add(erp_sku_id);
    duplicateSkuIds.push(erp_sku_id);
    const sparse = i % 3 === 0;
    duplicates.push({
      ...src,
      erp_sku_id,
      erp_code: realisticDuplicateCode(src, i),
      manufacturer_part_number: sparse ? "*" : src.manufacturer_part_number,
      raw_description: messierDuplicate(src.raw_description, rng),
      is_active: i % 2 === 0 ? false : src.is_active,
      updated_at: "2026-11-02T08:00:00-06:00",
      structured_specs: sparse ? sparseDuplicateSpecs(src.structured_specs) : { ...src.structured_specs },
    });
  }

  const skus = [...unique, ...duplicates].slice(0, targetCount);
  if (skus.length !== targetCount) {
    throw new Error(`Expected ${targetCount} SKUs, generated ${skus.length}`);
  }
  assertUniqueCatalogKeys(skus, new Set(duplicateSkuIds));

  const copperIds = skus.filter((s) => s.is_copper_indexed && s.is_active).map((s) => s.erp_sku_id);
  const staleCount = Math.round(copperIds.length * 0.08);
  const staleSet = new Set(rng.shuffle(copperIds).slice(0, staleCount));

  const duplicateSet = new Set(duplicateSkuIds);
  const prices: CanonicalPriceRecord[] = skus.map((sku) => priceFor(sku, staleSet.has(sku.erp_sku_id), rng));
  const stock: CanonicalStockRecord[] = skus.flatMap((sku) =>
    duplicateSet.has(sku.erp_sku_id) ? stockForDuplicate(sku) : stockFor(sku, rng),
  );
  return { skus, prices, stock, duplicateSkuIds };
}

/**
 * Ids must be unique across the whole seed. MPNs must be unique per brand, compared without
 * separators as the matcher does. Seeded ERP duplicates (`duplicateSkuIds`) repeat their
 * source MPN on purpose, so only their ids are checked.
 */
export function assertUniqueCatalogKeys(
  skus: CatalogSku[],
  duplicateSkuIds: ReadonlySet<string> = new Set(),
): void {
  const ids = new Set<string>();
  const mpnOwner = new Map<string, string>();
  const problems: string[] = [];
  for (const sku of skus) {
    if (ids.has(sku.erp_sku_id)) problems.push(`erp_sku_id ${sku.erp_sku_id}`);
    ids.add(sku.erp_sku_id);
    if (duplicateSkuIds.has(sku.erp_sku_id)) continue;
    const mpn = sku.manufacturer_part_number.toUpperCase().replace(/[\s\-/]/g, "");
    const key = `${sku.canonical_brand}|${mpn}`;
    const owner = mpnOwner.get(key);
    if (owner !== undefined) problems.push(`MPN ${key} (${owner}, ${sku.erp_sku_id})`);
    else mpnOwner.set(key, sku.erp_sku_id);
  }
  if (problems.length > 0) {
    throw new Error(`Sandbox catalog has ${problems.length} duplicate keys: ${problems.slice(0, 10).join("; ")}`);
  }
}

function generateCables(): CatalogSku[] {
  const out: CatalogSku[] = [];
  const packs: Array<{ uom: string; factor: number; token: string }> = [
    { uom: "M", factor: 1, token: "XM" },
    { uom: "RLL100", factor: 100, token: "R/100M" },
    { uom: "CAR1000", factor: 1000, token: "C/1000M" },
  ];
  for (const brand of CABLE_BRANDS) {
    for (const gauge of CABLE_GAUGES) {
      for (const color of CABLE_COLORS) {
        for (const pack of packs) {
          // Carretes only for heavier commercial gauges to keep mix realistic.
          if (pack.uom === "CAR1000" && !["6", "4", "2", "1/0", "2/0"].includes(gauge)) continue;
          const gaugeToken = gaugeIdToken(gauge);
          const id = `${brand.prefix}-THW${gaugeToken}-${color.code}-${pack.uom}`;
          out.push({
            erp_sku_id: id,
            erp_code: id,
            manufacturer_part_number: id,
            raw_description: `CAB CU ${brand.insulation} CAL ${gauge} ${color.code} ${pack.token} ${brand.brand_raw} 600V`,
            brand_raw: brand.brand_raw,
            category_raw: "CABLES Y CONDUCTORES",
            selling_uom: pack.uom,
            base_uom: "M",
            pack_conversion_factor: pack.factor,
            is_copper_indexed: true,
            is_active: true,
            sat_clave_prod_serv: brand.sat,
            updated_at: SNAPSHOT_AT,
            category: "cable",
            canonical_brand: brand.canonical_brand,
            structured_specs: {
              gauge_awg: gauge,
              insulation: brand.insulation,
              conductor: "Cu",
              color: color.name,
              pack_meters: pack.factor,
              voltage_v: 600,
              nom_standard: "NOM-063-SCFI",
            },
          });
        }
      }
    }
  }

  // XHHW-2 subset
  for (const brand of CABLE_BRANDS.slice(0, 2)) {
    for (const gauge of ["12", "10", "8", "6", "4", "2"] as const) {
      for (const color of CABLE_COLORS.slice(0, 3)) {
        const id = `${brand.prefix}-XHHW${gauge}-${color.code}-RLL100`;
        out.push({
          erp_sku_id: id,
          erp_code: id,
          manufacturer_part_number: id,
          raw_description: `CAB CU XHHW-2 CAL ${gauge} ${color.code} R/100M ${brand.brand_raw} 600V`,
          brand_raw: brand.brand_raw,
          category_raw: "CABLES Y CONDUCTORES",
          selling_uom: "RLL100",
          base_uom: "M",
          pack_conversion_factor: 100,
          is_copper_indexed: true,
          is_active: true,
          sat_clave_prod_serv: "26121636",
          updated_at: SNAPSHOT_AT,
          category: "cable",
          canonical_brand: brand.canonical_brand,
          structured_specs: {
            gauge_awg: gauge,
            insulation: "XHHW-2",
            conductor: "Cu",
            color: color.name,
            pack_meters: 100,
            voltage_v: 600,
            nom_standard: "NOM-063-SCFI",
          },
        });
      }
    }
  }
  return out;
}

function generateBreakers(): CatalogSku[] {
  const out: CatalogSku[] = [];
  for (const fam of BREAKER_FAMILIES) {
    for (const poles of BREAKER_POLES) {
      for (const amps of BREAKER_AMPS) {
        if (poles === 1 && amps > MAX_1P_MINIATURE_AMPS) continue;
        const mpn = breakerMpn(fam, poles, amps);
        const volt = poles === 1 ? fam.voltage_v : poles === 2 ? 240 : 240;
        out.push({
          erp_sku_id: mpn,
          erp_code: `${fam.brand_raw}-${mpn}`,
          manufacturer_part_number: mpn,
          raw_description: `INT TERM ${fam.series} ${poles}P ${amps}A ${fam.brand_raw}`,
          brand_raw: fam.brand_raw,
          category_raw: "INTERRUPTORES TERMOMAGNETICOS",
          selling_uom: "PZA",
          base_uom: "PZA",
          pack_conversion_factor: 1,
          is_copper_indexed: false,
          is_active: true,
          sat_clave_prod_serv: "39121004",
          updated_at: SNAPSHOT_AT,
          category: "breaker",
          canonical_brand: fam.canonical_brand,
          structured_specs: {
            poles,
            amps,
            voltage_v: poles === 1 ? 120 : volt,
            kaic: fam.kaic,
            mount: fam.mount,
            series: fam.series,
            busbar_family: fam.busbar_family,
          },
        });
      }
    }
  }

  return out;
}

function generateMccbs(): CatalogSku[] {
  const out: CatalogSku[] = [];
  const families = [
    {
      brand_raw: "SQD",
      canonical_brand: "Schneider Electric / Square D",
      series: "POWERPACT",
      busbar_family: "POWERPACT",
      prefix: "SQD-HDL3",
      mpn: (amps: number) => `HDL3${amps}`,
      desc: (amps: number) => `INT TERM CAJA MOLDEADA POWERPACT 3P ${amps}A SQD 18KA`,
    },
    {
      brand_raw: "SIEMENS",
      canonical_brand: "Siemens",
      series: "3VA",
      busbar_family: "3VA",
      prefix: "SIE-3VA",
      mpn: (amps: number) => `3VA13${amps}`,
      desc: (amps: number) => `INT TERM CAJA MOLDEADA SENTRON 3VA 3P ${amps}A SIEMENS 25KA`,
    },
    {
      brand_raw: "ABB",
      canonical_brand: "ABB",
      series: "TMAX",
      busbar_family: "TMAX",
      prefix: "ABB-TMAX",
      mpn: (amps: number) => `TMAXT3${amps}`,
      desc: (amps: number) => `INT TERM CAJA MOLDEADA TMAX T3 3P ${amps}A ABB 25KA`,
    },
  ];
  for (const fam of families) {
    for (const amps of [100, 125, 150, 200, 225, 250]) {
      const id = `${fam.prefix}${amps}`;
      out.push({
        erp_sku_id: id,
        erp_code: id,
        manufacturer_part_number: fam.mpn(amps),
        raw_description: fam.desc(amps),
        brand_raw: fam.brand_raw,
        category_raw: "INTERRUPTORES TERMOMAGNETICOS",
        selling_uom: "PZA",
        base_uom: "PZA",
        pack_conversion_factor: 1,
        is_copper_indexed: false,
        is_active: true,
        sat_clave_prod_serv: "39121004",
        updated_at: SNAPSHOT_AT,
        category: "breaker",
        canonical_brand: fam.canonical_brand,
        structured_specs: {
          poles: 3,
          amps,
          voltage_v: 600,
          kaic: fam.series === "POWERPACT" ? 18 : 25,
          mount: "atornillable",
          series: fam.series,
          busbar_family: fam.busbar_family,
        },
      });
    }
  }
  return out;
}

function breakerMpn(fam: BreakerFamily, poles: number, amps: number): string {
  if (fam.series === "QO") return `QO${poles}${amps}`;
  if (fam.series === "QOB") return `QOB${poles}${amps}`;
  if (fam.series === "QP") return `Q${poles}${amps}`;
  if (fam.series === "SH200") {
    const polesCode = poles === 1 ? "201" : poles === 2 ? "202" : "203";
    return `S${polesCode}-${amps}`;
  }
  if (fam.series === "BR") return `BR${poles}${amps}`;
  return `${fam.mpnPrefix}${poles}${amps}`;
}

function generateLoadCenters(): CatalogSku[] {
  const out: CatalogSku[] = [];
  const families = [
    { brand_raw: "SQD", canonical: "Schneider Electric / Square D", series: "QOD", prefix: "QOD" },
    { brand_raw: "SIEMENS", canonical: "Siemens", series: "LOW", prefix: "SIE-LC" },
    { brand_raw: "IUSA", canonical: "IUSA", series: "IUSA", prefix: "IUSA-LC" },
  ];
  for (const fam of families) {
    for (const spaces of [2, 4, 6, 8, 12, 16, 20, 24, 30, 40]) {
      for (const flush of [true, false]) {
        const mount = flush ? "EMP" : "SOB";
        const id = `${fam.prefix}${spaces}${mount}`;
        out.push({
          erp_sku_id: id,
          erp_code: id,
          manufacturer_part_number: id,
          raw_description: `CENTRO CARGA ${fam.series} ${spaces}P ${flush ? "EMPOTRAR" : "SOBREPONER"} ${fam.brand_raw}`,
          brand_raw: fam.brand_raw,
          category_raw: "CENTROS DE CARGA",
          selling_uom: "PZA",
          base_uom: "PZA",
          pack_conversion_factor: 1,
          is_copper_indexed: false,
          is_active: true,
          sat_clave_prod_serv: "39121300",
          updated_at: SNAPSHOT_AT,
          category: "load_center",
          canonical_brand: fam.canonical,
          structured_specs: {
            spaces,
            series: fam.series,
            flush_mount: flush,
            mount: flush ? "empotrar" : "sobreponer",
            busbar_family: fam.series === "QOD" ? "QO" : fam.series,
          },
        });
      }
    }
  }
  return out;
}

function generateContactors(): CatalogSku[] {
  const out: CatalogSku[] = [];
  const families = [
    { brand_raw: "SQD", canonical: "Schneider Electric / Square D", series: "TESYS-D", prefix: "LC1D" },
    { brand_raw: "SIEMENS", canonical: "Siemens", series: "SIRIUS-3RT", prefix: "3RT" },
    { brand_raw: "ABB", canonical: "ABB", series: "AF", prefix: "AF" },
    { brand_raw: "EATON", canonical: "Eaton", series: "DILM", prefix: "DILM" },
  ];
  for (const fam of families) {
    for (const amps of [9, 12, 18, 25, 32, 40, 50, 65, 80, 95]) {
      for (const coil of [24, 127, 220]) {
        const id = `${fam.prefix}${amps}-${coil}`;
        out.push({
          erp_sku_id: id,
          erp_code: id,
          manufacturer_part_number: id,
          raw_description: `CONTACTOR ${fam.series} ${amps}A BOB ${coil}V ${fam.brand_raw}`,
          brand_raw: fam.brand_raw,
          category_raw: "CONTACTORES",
          selling_uom: "PZA",
          base_uom: "PZA",
          pack_conversion_factor: 1,
          is_copper_indexed: false,
          is_active: true,
          sat_clave_prod_serv: "39121521",
          updated_at: SNAPSHOT_AT,
          category: "contactor",
          canonical_brand: fam.canonical,
          structured_specs: {
            amps,
            series: fam.series,
            coil_voltage_v: coil,
            poles: 3,
            voltage_v: 600,
          },
        });
      }
    }
  }
  return out;
}

function generateFuses(): CatalogSku[] {
  const out: CatalogSku[] = [];
  const families = [
    { brand_raw: "BUSSMANN", canonical_brand: "Eaton / Bussmann", prefix: "BUS", classes: ["FRS-R", "LPJ", "KTN-R", "LPN-RK"] },
    { brand_raw: "MERSEN", canonical_brand: "Mersen", prefix: "MER", classes: ["TRS-R", "A6D"] },
  ];
  for (const fam of families) {
    for (const amps of [5, 10, 15, 20, 30, 40, 50, 60, 70, 80, 90, 100, 125, 150, 200]) {
      for (const cls of fam.classes) {
        const id = `${fam.prefix}-${cls}-${amps}`;
        const voltage = FUSE_CLASS_VOLTAGE_V[cls];
        if (!voltage) {
          throw new Error(`Missing fuse voltage for class ${cls}`);
        }
        out.push({
          erp_sku_id: id,
          erp_code: id,
          manufacturer_part_number: `${cls}${amps}`,
          raw_description: `FUSIBLE ${cls} ${amps}A ${fam.brand_raw} ${voltage}V`,
          brand_raw: fam.brand_raw,
          category_raw: "FUSIBLES",
          selling_uom: "PZA",
          base_uom: "PZA",
          pack_conversion_factor: 1,
          is_copper_indexed: false,
          is_active: true,
          sat_clave_prod_serv: "39121610",
          updated_at: SNAPSHOT_AT,
          category: "fuse",
          canonical_brand: fam.canonical_brand,
          structured_specs: { amps, fuse_class: cls, voltage_v: voltage },
        });
      }
    }
  }
  return out;
}

function generateWiringDevices(): CatalogSku[] {
  const out: CatalogSku[] = [];
  const brands = [
    { brand_raw: "LEVITON", canonical: "Leviton", prefix: "LEV" },
    { brand_raw: "LEGRAND", canonical: "Legrand", prefix: "LEG" },
    { brand_raw: "SQD", canonical: "Schneider Electric / Square D", prefix: "SQD-WD" },
  ];
  const devices = [
    { code: "DUP-COM", desc: "CONTACTO DUPLEX POLARIZADO GRADO COMERCIAL", pack: "PZA", factor: 1 },
    { code: "DUP-IND", desc: "CONTACTO DUPLEX POLARIZADO GRADO INDUSTRIAL", pack: "PZA", factor: 1 },
    { code: "APAG-SEN", desc: "APAGADOR SENCILLO 15A", pack: "PZA", factor: 1 },
    { code: "APAG-3V", desc: "APAGADOR 3 VIAS 15A", pack: "PZA", factor: 1 },
    { code: "GFCI-20", desc: "CONTACTO GFCI 20A FALLA TIERRA", pack: "PZA", factor: 1 },
    { code: "PLACA-DUP", desc: "PLACA NYLON CONTACTO DUPLEX", pack: "CJA10", factor: 10 },
    { code: "CAN-25X16", desc: "CANALETA CON ADHESIVO 25X16", pack: "TRM3M", factor: 3 },
    { code: "CAN-40X25", desc: "CANALETA CON ADHESIVO 40X25", pack: "TRM3M", factor: 3 },
  ];
  const colors = ["MARFIL", "BLANCO", "GRIS"];
  for (const brand of brands) {
    for (const device of devices) {
      for (const color of colors) {
        const id = `${brand.prefix}-${device.code}-${color.slice(0, 3)}`;
        const selling = device.pack;
        out.push({
          erp_sku_id: id,
          erp_code: id,
          manufacturer_part_number: id,
          raw_description: `${device.desc} ${color} ${brand.brand_raw}`,
          brand_raw: brand.brand_raw,
          category_raw: "MATERIAL DE INSTALACION",
          selling_uom: selling,
          base_uom: selling === "TRM3M" ? "M" : "PZA",
          pack_conversion_factor: device.factor,
          is_copper_indexed: false,
          is_active: true,
          sat_clave_prod_serv: "39121402",
          updated_at: SNAPSHOT_AT,
          category: device.code.startsWith("CAN") ? "conduit" : "wiring_device",
          canonical_brand: brand.canonical,
          structured_specs: {
            color: color.toLowerCase(),
            series: device.code,
          },
        });
      }
    }
  }
  return out;
}

function generateConduit(): CatalogSku[] {
  const out: CatalogSku[] = [];
  const sizes = ["1/2", "3/4", "1", "1-1/4", "1-1/2", "2"];
  const types = [
    { code: "POL-NJA", desc: "POLIDUCTO NARANJA", uom: "M", factor: 1, base: "M" },
    { code: "POL-NJA-R", desc: "POLIDUCTO NARANJA ROLLO", uom: "RLL100", factor: 50, base: "M" },
    { code: "PDG", desc: "TUBO CONDUIT PARED DELGADA", uom: "TRM3M", factor: 3, base: "M" },
    { code: "PGG", desc: "TUBO CONDUIT PARED GRUESA", uom: "TRM3M", factor: 3, base: "M" },
    { code: "PVC-PES", desc: "TUBO PVC PESADO", uom: "TRM3M", factor: 3, base: "M" },
    { code: "COP-PDG", desc: "COPLE PARED DELGADA", uom: "PZA", factor: 1, base: "PZA" },
    { code: "CON-PDG", desc: "CONECTOR PARED DELGADA", uom: "PZA", factor: 1, base: "PZA" },
    { code: "COD-PDG", desc: "CODO PARED DELGADA", uom: "PZA", factor: 1, base: "PZA" },
  ];
  for (const type of types) {
    for (const size of sizes) {
      const sizeTok = size.replace("/", "").replace("-", "");
      const id = `${type.code}-${sizeTok}`;
      const factor = type.code === "POL-NJA-R" ? (size === "1/2" || size === "3/4" ? 50 : 50) : type.factor;
      out.push({
        erp_sku_id: id,
        erp_code: id,
        manufacturer_part_number: id,
        raw_description: `${type.desc} ${size} IN`,
        brand_raw: "GENERICO",
        category_raw: "TUBERIA Y CANALIZACION",
        selling_uom: type.uom,
        base_uom: type.base,
        pack_conversion_factor: factor,
        is_copper_indexed: false,
        is_active: true,
        sat_clave_prod_serv: "39131700",
        updated_at: SNAPSHOT_AT,
        category: "conduit",
        canonical_brand: "Genérico",
        structured_specs: {
          conduit_inches: size,
          conduit_type: type.code,
          pack_meters: type.base === "M" ? factor : undefined,
        },
      });
    }
  }

  // Cable tray
  for (const width of [15, 20, 30, 40, 50]) {
    const id = `CHAR-ESC-${width}`;
    out.push({
      erp_sku_id: id,
      erp_code: id,
      manufacturer_part_number: id,
      raw_description: `CHAROLA TIPO ESCALERA ${width}CM 3M GALV`,
      brand_raw: "GENERICO",
      category_raw: "TUBERIA Y CANALIZACION",
      selling_uom: "TRM3M",
      base_uom: "M",
      pack_conversion_factor: 3,
      is_copper_indexed: false,
      is_active: true,
      sat_clave_prod_serv: "39131700",
      updated_at: SNAPSHOT_AT,
      category: "conduit",
      canonical_brand: "Genérico",
      structured_specs: { conduit_type: "CHAROLA", series: `${width}CM` },
    });
  }
  return out;
}

function generateEnclosuresAndLighting(): CatalogSku[] {
  const out: CatalogSku[] = [];
  for (const size of ["202015", "303020", "404020", "505025", "606030", "808030"]) {
    const id = `GAB-NEMA1-${size}`;
    out.push({
      erp_sku_id: id,
      erp_code: id,
      manufacturer_part_number: id,
      raw_description: `GABINETE METALICO NEMA 1 ${size} CM`,
      brand_raw: "GENERICO",
      category_raw: "GABINETES",
      selling_uom: "PZA",
      base_uom: "PZA",
      pack_conversion_factor: 1,
      is_copper_indexed: false,
      is_active: true,
      sat_clave_prod_serv: "39121305",
      updated_at: SNAPSHOT_AT,
      category: "enclosure",
      canonical_brand: "Genérico",
      structured_specs: { series: size },
    });
  }
  for (const watts of [13, 18, 24, 36, 40, 50]) {
    for (const tipo of ["LED-T8", "LED-HB", "LED-REF"]) {
      const id = `${tipo}-${watts}W`;
      out.push({
        erp_sku_id: id,
        erp_code: id,
        manufacturer_part_number: id,
        raw_description: `LUMINARIA ${tipo} ${watts}W 127V`,
        brand_raw: "GENERICO",
        category_raw: "ILUMINACION",
        selling_uom: "PZA",
        base_uom: "PZA",
        pack_conversion_factor: 1,
        is_copper_indexed: false,
        is_active: true,
        sat_clave_prod_serv: "39101600",
        updated_at: SNAPSHOT_AT,
        category: "lighting",
        canonical_brand: "Genérico",
        structured_specs: { amps: watts, voltage_v: 127, series: tipo },
      });
    }
  }
  return out;
}

interface CounterProduct {
  code: string;
  desc: string;
  category_raw: string;
  sat: string;
  list_mxn: number;
  brand?: "KLEIN" | "TRUPER" | "3M";
}

const BOXES = { category_raw: "CAJAS Y TAPAS", sat: "39121300" };
const SCREWS = { category_raw: "TORNILLERIA", sat: "31161500" };
const TAPES = { category_raw: "CINTAS", sat: "31201500" };
const TOOLS = { category_raw: "HERRAMIENTA MANUAL", sat: "27110000" };

/** Everyday counter products outside the quotable categories. Invented codes and prices. */
const COUNTER_PRODUCTS: CounterProduct[] = [
  { code: "CHA-GAL-EST", desc: "CHALUPA GALV ESTANDAR", list_mxn: 9, ...BOXES },
  { code: "CHA-GAL-RFZ", desc: "CHALUPA GALV REFORZADA", list_mxn: 14, ...BOXES },
  { code: "CHA-PVC", desc: "CHALUPA PVC", list_mxn: 8, ...BOXES },
  ...["1/2", "3/4", "1"].map((size) => ({
    code: `CCU-GAL-${size.replace("/", "")}`,
    desc: `CAJA CUADRADA GALV ${size}`,
    list_mxn: 24,
    ...BOXES,
  })),
  ...["1/2", "3/4"].map((size) => ({
    code: `COC-GAL-${size.replace("/", "")}`,
    desc: `CAJA OCTAGONAL GALV ${size}`,
    list_mxn: 21,
    ...BOXES,
  })),
  { code: "TCU-GAL", desc: "TAPA CUADRADA GALV", list_mxn: 9, ...BOXES },
  { code: "SCU-GAL", desc: "SOBRETAPA CUADRADA GALV", list_mxn: 12, ...BOXES },
  { code: "TOC-GAL", desc: "TAPA OCTAGONAL GALV", list_mxn: 8, ...BOXES },
  ...["8X1/2", "8X3/4", "8X1", "8X1-1/2", "10X1", "10X1-1/2"].flatMap((size) => [
    { code: `TAU-${size.replace(/[/-]/g, "")}`, desc: `TORNILLO AUTORROSCANTE ${size}`, list_mxn: 1.2, ...SCREWS },
    { code: `PIJ-${size.replace(/[/-]/g, "")}`, desc: `PIJA ${size}`, list_mxn: 0.9, ...SCREWS },
  ]),
  ...["1/4", "5/16", "3/8"].map((size) => ({
    code: `TAQ-${size.replace("/", "")}`,
    desc: `TAQUETE PLASTICO ${size}`,
    list_mxn: 0.8,
    ...SCREWS,
  })),
  { code: "CIN-S33", desc: "CINTA AISLAR SUPER 33 NEGRA", brand: "3M", list_mxn: 98, ...TAPES },
  ...["NEGRA", "ROJA", "BLANCA", "VERDE", "AZUL"].map((color) => ({
    code: `CIN-TFX-${color.slice(0, 3)}`,
    desc: `CINTA AISLAR TEMFLEX ${color}`,
    brand: "3M" as const,
    list_mxn: 32,
    ...TAPES,
  })),
  { code: "CIN-VUL-23", desc: "CINTA VULCANIZABLE 23", brand: "3M", list_mxn: 210, ...TAPES },
  { code: "CIN-TRU-NEG", desc: "CINTA AISLAR NEGRA", brand: "TRUPER", list_mxn: 18, ...TAPES },
  { code: "PEL-KLE", desc: "PINZA ELECTRICISTA 9IN", brand: "KLEIN", list_mxn: 980, ...TOOLS },
  { code: "PEL-TRU", desc: "PINZA ELECTRICISTA 8IN", brand: "TRUPER", list_mxn: 210, ...TOOLS },
  { code: "PCO-KLE", desc: "PINZA CORTE DIAGONAL 8IN", brand: "KLEIN", list_mxn: 890, ...TOOLS },
  { code: "PCO-TRU", desc: "PINZA CORTE DIAGONAL 7IN", brand: "TRUPER", list_mxn: 185, ...TOOLS },
  { code: "PPU-KLE", desc: "PINZA PUNTA 8IN", brand: "KLEIN", list_mxn: 760, ...TOOLS },
  { code: "PPU-TRU", desc: "PINZA PUNTA 6IN", brand: "TRUPER", list_mxn: 160, ...TOOLS },
  { code: "PPE-KLE", desc: "PINZA PELACABLE", brand: "KLEIN", list_mxn: 690, ...TOOLS },
  { code: "PPE-TRU", desc: "PINZA PELACABLE", brand: "TRUPER", list_mxn: 240, ...TOOLS },
  { code: "DPL-TRU", desc: "DESARMADOR PLANO 1/4", brand: "TRUPER", list_mxn: 58, ...TOOLS },
  { code: "DCR-TRU", desc: "DESARMADOR CRUZ PH2", brand: "TRUPER", list_mxn: 58, ...TOOLS },
  { code: "DPL-KLE", desc: "DESARMADOR PLANO 1/4", brand: "KLEIN", list_mxn: 260, ...TOOLS },
  { code: "DCR-KLE", desc: "DESARMADOR CRUZ PH2", brand: "KLEIN", list_mxn: 260, ...TOOLS },
  { code: "FLX-5M", desc: "FLEXOMETRO 5M", brand: "TRUPER", list_mxn: 95, ...TOOLS },
  { code: "FLX-8M", desc: "FLEXOMETRO 8M", brand: "TRUPER", list_mxn: 165, ...TOOLS },
  { code: "NAV-KLE", desc: "NAVAJA ELECTRICISTA", brand: "KLEIN", list_mxn: 420, ...TOOLS },
  { code: "GJA-20M", desc: "GUIA JALACABLE 20M", brand: "TRUPER", list_mxn: 390, ...TOOLS },
  { code: "GJA-30M", desc: "GUIA JALACABLE 30M", brand: "TRUPER", list_mxn: 540, ...TOOLS },
  { code: "ARS-TRU", desc: "ARCO SEGUETA", brand: "TRUPER", list_mxn: 175, ...TOOLS },
  ...["1/4", "5/16", "3/8"].map((size) => ({
    code: `BCO-${size.replace("/", "")}`,
    desc: `BROCA CONCRETO ${size}`,
    brand: "TRUPER" as const,
    list_mxn: 42,
    ...TOOLS,
  })),
];

const COUNTER_LIST_MXN = new Map(COUNTER_PRODUCTS.map((product) => [product.code, product.list_mxn]));
const COUNTER_BRANDS = { KLEIN: "Klein Tools", TRUPER: "Truper", "3M": "3M" } as const;

function generateCounterProducts(): CatalogSku[] {
  return COUNTER_PRODUCTS.map(({ code, desc, category_raw, sat, brand }) => ({
    erp_sku_id: code,
    erp_code: code,
    manufacturer_part_number: code,
    raw_description: brand ? `${desc} ${brand}` : desc,
    brand_raw: brand ?? "GENERICO",
    category_raw,
    selling_uom: "PZA",
    base_uom: "PZA",
    pack_conversion_factor: 1,
    is_copper_indexed: false,
    is_active: true,
    sat_clave_prod_serv: sat,
    updated_at: SNAPSHOT_AT,
    category: "other",
    canonical_brand: brand ? COUNTER_BRANDS[brand] : "Genérico",
    structured_specs: {},
  }));
}

const FITTING_KINDS = [
  { code: "CREG", name: "CAJA REGISTRO" },
  { code: "MON", name: "MONITOR PARED DELGADA" },
  { code: "CTU", name: "CONTRATUERCA" },
  { code: "ABU", name: "ABRAZADERA UNICANAL" },
  { code: "ABO", name: "ABRAZADERA OMEGA" },
  { code: "CLB", name: "CONDULET LB" },
  { code: "CLL", name: "CONDULET LL" },
  { code: "CTE", name: "CONDULET TEE" },
  { code: "TCO", name: "TAPA CONDULET" },
  { code: "ECO", name: "EMPAQUE CONDULET" },
  { code: "NIP", name: "NIPLE" },
  { code: "RBU", name: "REDUCCION BUSHING" },
  { code: "TUN", name: "TUERCA UNION" },
  { code: "MUF", name: "MUFA" },
  { code: "COL", name: "COLGADOR PERA" },
  { code: "GRA", name: "GRAPA" },
] as const;
const FITTING_FINISHES = [
  { code: "GAL", name: "GALV" },
  { code: "ALU", name: "ALUM" },
  { code: "INX", name: "INOX" },
  { code: "ZMK", name: "ZAMAK" },
] as const;
const FITTING_DUTIES = [
  { code: "LIG", name: "LIGERO" },
  { code: "EST", name: "ESTANDAR" },
  { code: "RFZ", name: "REFORZADO" },
  { code: "INT", name: "INTEMPERIE" },
] as const;
const FITTING_SIZES = [
  { inches: "1/2", mm: "13MM" },
  { inches: "3/4", mm: "19MM" },
  { inches: "1", mm: "25MM" },
  { inches: "1-1/4", mm: "32MM" },
  { inches: "1-1/2", mm: "38MM" },
  { inches: "2", mm: "51MM" },
] as const;

/** Sizes stay glued to their unit so filler never holds a bare number that customer text could hit. */
function makeFillerSku(n: number): CatalogSku {
  const at = <T>(items: readonly T[], index: number): T => items[index % items.length]!;
  const size = at(FITTING_SIZES, n);
  const group = Math.floor(n / FITTING_SIZES.length);
  const kind = at(FITTING_KINDS, group);
  const variant = Math.floor(group / FITTING_KINDS.length);
  const finish = at(FITTING_FINISHES, variant);
  const duty = at(FITTING_DUTIES, Math.floor(variant / FITTING_FINISHES.length));
  const id = `${kind.code}-${size.mm}-${finish.code}-${duty.code}`;
  return {
    erp_sku_id: id,
    erp_code: id,
    manufacturer_part_number: id,
    raw_description: `${kind.name} ${size.mm} ${finish.name} ${duty.name}`,
    brand_raw: "GENERICO",
    category_raw: "TUBERIA Y CANALIZACION",
    selling_uom: "PZA",
    base_uom: "PZA",
    pack_conversion_factor: 1,
    is_copper_indexed: false,
    is_active: true,
    sat_clave_prod_serv: "39131700",
    updated_at: SNAPSHOT_AT,
    category: "conduit",
    canonical_brand: "Genérico",
    structured_specs: { conduit_inches: size.inches, conduit_type: kind.name },
  };
}

function messierDuplicate(desc: string, rng: Rng): string {
  const variants = [
    desc.replace("INT TERM", "INTERRUPTOR TERMOMAG"),
    desc.replace("CAB CU", "CABLE COBRE"),
    `${desc} *`,
    desc.replace("  ", " "),
    desc.toLowerCase().toUpperCase(),
  ];
  return rng.pick(variants);
}

function priceFor(sku: CatalogSku, stale: boolean, rng: Rng): CanonicalPriceRecord {
  const usd = sku.category === "breaker" || sku.category === "contactor" || sku.category === "fuse";
  const base = basePriceMxn(sku, rng);
  const currency = usd && rng.chance(0.55) ? "USD" : "MXN";
  const list = currency === "USD" ? round4(base / 20.45) : round4(base);
  const costRatio = sku.category === "cable" ? 0.8 : 0.72;
  const minMargin = sku.category === "cable" ? 12 : sku.category === "breaker" ? 18 : 15;
  return {
    erp_sku_id: sku.erp_sku_id,
    price_list_code: "LISTA_BASE",
    currency,
    list_price: list,
    unit_cost: round4(list * costRatio),
    min_margin_pct: minMargin,
    price_updated_at: stale ? STALE_PRICE_AT : FRESH_PRICE_AT,
  };
}

function basePriceMxn(sku: CatalogSku, rng: Rng): number {
  const jitter = 0.92 + rng.next() * 0.16;
  if (sku.category === "cable") {
    const gauge = sku.structured_specs.gauge_awg ?? "12";
    const perMeter: Record<string, number> = {
      "14": 8.5,
      "12": 12.4,
      "10": 19.8,
      "8": 32,
      "6": 48,
      "4": 78,
      "2": 118,
      "1/0": 155,
      "2/0": 190,
      "3/0": 235,
      "4/0": 290,
    };
    const meters = sku.pack_conversion_factor;
    return (perMeter[gauge] ?? 20) * meters * jitter;
  }
  if (sku.category === "breaker") {
    const amps = sku.structured_specs.amps ?? 20;
    const poles = sku.structured_specs.poles ?? 1;
    return (80 + amps * 4) * poles * jitter * (sku.structured_specs.series === "POWERPACT" ? 18 : 1);
  }
  if (sku.category === "load_center") {
    return (350 + (sku.structured_specs.spaces ?? 8) * 45) * jitter;
  }
  if (sku.category === "contactor") {
    return (420 + (sku.structured_specs.amps ?? 9) * 18) * jitter;
  }
  if (sku.category === "fuse") {
    return (35 + (sku.structured_specs.amps ?? 10) * 1.8) * jitter;
  }
  if (sku.category === "wiring_device") return 28 * jitter * sku.pack_conversion_factor;
  if (sku.category === "conduit") return 18 * jitter * Math.max(sku.pack_conversion_factor, 1);
  if (sku.category === "enclosure") return 850 * jitter;
  if (sku.category === "lighting") return 160 * jitter;
  return (COUNTER_LIST_MXN.get(sku.manufacturer_part_number) ?? 50) * jitter;
}

function realisticDuplicateId(src: CatalogSku, i: number, used: Set<string>): string {
  const candidates = [
    `ALT${String(10000 + i)}`,
    `SAE${String(200000 + i)}`,
    `${src.erp_code.replace(/[^A-Z0-9]/gi, "").slice(0, 12)}B${i + 1}`,
  ];
  for (const id of candidates) {
    if (!used.has(id)) return id;
  }
  return `ERP${String(300000 + i)}`;
}

function realisticDuplicateCode(src: CatalogSku, i: number): string {
  if (i % 3 === 0) return `${src.erp_code}-B`;
  if (i % 3 === 1) return String(400000 + i);
  return `CPQ-${String(500000 + i)}`;
}

function sparseDuplicateSpecs(specs: CatalogSku["structured_specs"]): CatalogSku["structured_specs"] {
  const next = { ...specs };
  delete next.kaic;
  delete next.nom_standard;
  delete next.voltage_v;
  return next;
}

function stockForDuplicate(sku: CatalogSku): CanonicalStockRecord[] {
  return BRANCHES.map((branch) => ({
    erp_sku_id: sku.erp_sku_id,
    branch_code: branch.branch_code,
    branch_name: branch.branch_name,
    qty_on_hand: 0,
    qty_committed: 0,
    qty_available: 0,
    snapshot_at: SNAPSHOT_AT,
  }));
}

function stockFor(sku: CatalogSku, rng: Rng): CanonicalStockRecord[] {
  // ~4% of SKUs fully out of stock to exercise Red / equivalent paths.
  const oos = rng.chance(0.04);
  return BRANCHES.map((branch) => {
    const onHand = oos ? 0 : rng.int(0, sku.category === "cable" ? 40 : 80);
    const committed = oos ? 0 : Math.min(onHand, rng.int(0, 5));
    return {
      erp_sku_id: sku.erp_sku_id,
      branch_code: branch.branch_code,
      branch_name: branch.branch_name,
      qty_on_hand: onHand,
      qty_committed: committed,
      qty_available: onHand - committed,
      snapshot_at: SNAPSHOT_AT,
    };
  });
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function isCanonicalCatalogSku(sku: CatalogSku): boolean {
  return sku.is_active && Boolean(sku.manufacturer_part_number) && sku.updated_at >= "2026-12-01";
}

export function findSku(
  skus: CatalogSku[],
  pred: (s: CatalogSku) => boolean,
): CatalogSku | undefined {
  return skus.find((s) => isCanonicalCatalogSku(s) && pred(s));
}
