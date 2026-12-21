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
import { findSku, isCanonicalCatalogSku, type CatalogSku } from "./catalog.js";
import { writeMessyBomCsv, writeMessyBomExcel, type ExcelBomLine } from "./excel.js";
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
  marca?: string;
  clave?: string;
  mpn?: string;
}

interface Template {
  id: string;
  title: string;
  kind: GoldenRfq["source_kind"];
  channel: GoldenRfq["channel"];
  lines: DraftLine[];
  message?: string;
  customer_erp_id?: string;
  includeIdentityColumns?: boolean;
  extraSheets?: Array<{ name: string; title: string; lines: DraftLine[] }>;
  csvDelimiter?: string;
  csvEncoding?: "utf8" | "latin1";
}

export async function generateGoldenRfqs(input: GoldenBuildInput): Promise<GoldenRfq[]> {
  const priceBySku = new Map(input.prices.map((p) => [p.erp_sku_id, p]));
  const stockBySku = groupStock(input.stock);
  const defaultCustomer = input.customers.find((c) => c.erp_customer_id === "CLI-0482")!;
  const sku = (id: string) => must(findSku(input.skus, (s) => s.erp_sku_id === id));

  const qo20 = sku("QO120");
  const qo230 = sku("QO230");
  const qo115 = sku("QO115");
  const qob120 = sku("QOB120");
  const siemens20 = sku("Q120");
  const abb20 = sku("S201-20");
  const eaton30 = sku("BR130");
  const cableVkn12Rj = sku("VKN-THW12-RJ-RLL100");
  const cableCdx12NgM = sku("CDMX-THW12-NG-M");
  const cableCdx12Ng100 = sku("CDMX-THW12-NG-RLL100");
  const cableIusa10Az = sku("IUSA-THW10-AZ-RLL100");
  const cableCdx10Ng = sku("CDMX-THW10-NG-RLL100");
  const cableVkn8Vd = sku("VKN-THW8-VD-RLL100");
  const cableCdx4Ng = sku("CDMX-THW4-NG-CAR1000");
  const xhhw = sku("CDMX-XHHW12-NG-RLL100");
  const qod6 = sku("QOD6EMP");
  const qod12Sob = sku("QOD12SOB");
  const sieLc8 = sku("SIE-LC8EMP");
  const iusaLc4 = sku("IUSA-LC4SOB");
  const poli34 = sku("POL-NJA-34");
  const poli12 = sku("POL-NJA-12");
  const pdg34 = sku("PDG-34");
  const pgg1 = sku("PGG-1");
  const pvc34 = sku("PVC-PES-34");
  const codo34 = sku("COD-PDG-34");
  const cople12 = sku("COP-PDG-12");
  const charola30 = sku("CHAR-ESC-30");
  const contactLev = sku("LEV-DUP-COM-BLA");
  const contactLeg = sku("LEG-DUP-IND-GRI");
  const apagador = sku("LEV-APAG-SEN-MAR");
  const gfci = sku("SQD-WD-GFCI-20-BLA");
  const canaleta = sku("LEV-CAN-25X16-BLA");
  const canaleta40 = sku("LEG-CAN-40X25-GRI");
  const mccb = sku("SQD-HDL3100");
  const mccb3va = sku("SIE-3VA150");
  const mccbTmax = sku("ABB-TMAX200");
  const lc1d = sku("LC1D18-220");
  const siemensRt = sku("3RT25-127");
  const abbAf = sku("AF32-24");
  const eatonDilm = sku("DILM40-220");
  const fuseFrs = sku("BUS-FRS-R-30");
  const fuseLpn = sku("BUS-LPN-RK-60");
  const fuseTrs = sku("MER-TRS-R-30");
  const fuseA6d = sku("MER-A6D-60");
  const gabinete = sku("GAB-NEMA1-303020");
  const gabineteGrande = sku("GAB-NEMA1-606030");
  const ledT8 = sku("LED-T8-18W");
  const ledHb = sku("LED-HB-36W");
  const ledRef = sku("LED-REF-50W");
  const staleCable = sku("IUSA-THW10-AZ-RLL100");
  const oosBreaker = sku("BR120");

  const templates: Template[] = [];

  templates.push(
    waTpl("GOLD-WA-01", "Pastillas QO mostrador", [
      line("3 pastillas QO de 20", 3, "PZA", qo20, { extra_flags: ["POLES_UNCONFIRMED"], notes: "polos no especificados" }),
      line("2 rollos cable 12 rojo THW Viakon", 2, "RLL100", cableVkn12Rj),
    ]),
    waTpl("GOLD-WA-02", "Cable 12 THW rojo", [
      line("cable 12 THW rojo viakon 2 rollos", 2, "RLL100", cableVkn12Rj),
      line("1 centro de carga QOD6 empotrar", 1, "PZA", qod6),
    ]),
    waTpl("GOLD-WA-03", "Poliducto 3/4", [
      line("50m poliducto naranja 3/4", 50, "M", poli34),
      line("10 contactos duplex polarizado grado comercial Leviton blanco", 10, "PZA", contactLev),
    ]),
    waTpl("GOLD-WA-04", "Tablerista mix", [
      line("6 pastillas QO 2x30", 6, "PZA", qo230),
      line("100 m cable 12 negro THW Condumex", 100, "M", cableCdx12NgM),
      line("canaleta con adhesivo 25x16 blanca 4 tramos", 4, "TRM3M", canaleta),
    ]),
    waTpl("GOLD-WA-05", "Acometida cable Condumex nave Santa Catarina", [
      line("250 metros de cable cal 12 negro THW Condumex rollo", 250, "M", cableCdx12Ng100, {
        notes: "UoM trap: meters requested, SKU sold as RLL100",
      }),
    ]),
    waTpl("GOLD-WA-06", "ALL CAPS ERP truncado breakers", [
      line("12 INT TERM QO 1P 15A SQD", 12, "PZA", qo115),
      line("6 INT TERM QOB 1P 20A SQD ATORNILLABLE", 6, "PZA", qob120),
      line("4 PASTILLA ABB SH200 1P 20A RIEL DIN", 4, "PZA", abb20),
    ]),
    waTpl("GOLD-WA-07", "Cables calibres mixtos", [
      line("1 rollo cable 10 negro THW Condumex", 1, "RLL100", cableCdx10Ng),
      line("2 rollos cable 8 verde THW Viakon", 2, "RLL100", cableVkn8Vd),
      line("1 carrete cable 4 negro THW Condumex", 1, "CAR1000", cableCdx4Ng),
    ]),
    waTpl("GOLD-WA-08", "Canalizacion obra negra", [
      line("20 tramos tubo conduit pared delgada 3/4", 20, "TRM3M", pdg34),
      line("8 tramos tubo conduit pared gruesa 1", 8, "TRM3M", pgg1),
      line("15 codos pared delgada 3/4", 15, "PZA", codo34),
    ]),
    waTpl("GOLD-WA-09", "Contactores y fusibles MRO", [
      line("2 contactores TeSys D 18A bobina 220V Square D", 2, "PZA", lc1d),
      line("3 fusibles FRS-R 30A Bussmann", 3, "PZA", fuseFrs),
      line("1 interruptor caja moldeada PowerPact 3P 100A SQD", 1, "PZA", mccb),
    ]),
    waTpl("GOLD-WA-10", "Iluminacion y gabinetes", [
      line("10 luminarias LED T8 18W", 10, "PZA", ledT8),
      line("2 gabinetes metalicos NEMA 1 303020", 2, "PZA", gabinete),
      line("4 reflectores LED 50W", 4, "PZA", ledRef),
    ]),
    waTpl("GOLD-WA-11", "Typos y slang de mostrador", [
      line("5 pastiyas QO de 20 1 polo Square D", 5, "PZA", qo20),
      line("30m poliduto naranja 1/2", 30, "M", poli12),
      line("1 rollo cable 12 ng THW condumx", 1, "RLL100", cableCdx12Ng100),
    ]),
    waTpl("GOLD-WA-12", "Centros de carga otras marcas", [
      line("1 centro de carga Siemens 8 espacios empotrar", 1, "PZA", sieLc8),
      line("2 centros de carga IUSA 4P sobreponer", 2, "PZA", iusaLc4),
      line("1 centro de carga QOD 12P sobreponer SQD", 1, "PZA", qod12Sob),
    ]),
    waTpl("GOLD-WA-13", "Dispositivos de cableado", [
      line("12 apagadores sencillos Leviton marfil", 12, "PZA", apagador),
      line("6 contactos GFCI 20A Square D blanco", 6, "PZA", gfci),
      line("8 contactos duplex industrial Legrand gris", 8, "PZA", contactLeg),
    ]),
    waTpl("GOLD-WA-14", "XHHW y PVC pesado", [
      line("1 rollo cable XHHW-2 cal 12 negro Condumex", 1, "RLL100", xhhw),
      line("10 tramos tubo PVC pesado 3/4", 10, "TRM3M", pvc34),
      line("20 coples pared delgada 1/2", 20, "PZA", cople12),
    ]),
    waTpl("GOLD-WA-15", "Siemens Sirius y Mersen", [
      line("1 contactor Siemens Sirius 25A bobina 127V", 1, "PZA", siemensRt),
      line("6 fusibles TRS-R 30A Mersen", 6, "PZA", fuseTrs),
      line("1 caja moldeada Sentron 3VA 3P 150A Siemens", 1, "PZA", mccb3va),
    ]),
    waTpl("GOLD-WA-16", "ABB y Eaton industrial", [
      line("2 contactores ABB AF 32A bobina 24V", 2, "PZA", abbAf),
      line("1 contactor Eaton DILM 40A bobina 220V", 1, "PZA", eatonDilm),
      line("1 interruptor Tmax T3 3P 200A ABB", 1, "PZA", mccbTmax),
    ]),
    waTpl("GOLD-WA-17", "Charola y canaleta 40x25", [
      line("6 tramos charola tipo escalera 30cm", 6, "TRM3M", charola30),
      line("5 tramos canaleta 40x25 gris Legrand", 5, "TRM3M", canaleta40),
      line("1 gabinete NEMA 1 606030", 1, "PZA", gabineteGrande),
    ]),
    waTpl("GOLD-WA-18", "Fusibles 250V y high bay", [
      line("4 fusibles LPN-RK 60A Bussmann", 4, "PZA", fuseLpn),
      line("4 fusibles A6D 60A Ferraz Shawmut", 4, "PZA", fuseA6d),
      line("3 luminarias LED high bay 36W", 3, "PZA", ledHb),
    ]),
    {
      id: "GOLD-WA-19",
      title: "WhatsApp 10 partidas obra comercial",
      kind: "WHATSAPP_TEXT",
      channel: "WHATSAPP",
      message: [
        "Buen día, me cotizan porfa:",
        "8 pastillas QO 1P 20A Square D",
        "3 rollos cable 12 rojo THW Viakon",
        "40m poliducto naranja 3/4",
        "1 centro de carga QOD6 empotrar",
        "10 contactos duplex comercial Leviton blanco",
        "6 tramos tubo conduit pared delgada 3/4",
        "2 contactores TeSys D 18A bobina 220V",
        "4 fusibles FRS-R 30A Bussmann",
        "5 luminarias LED T8 18W",
        "1 gabinete metalico NEMA 1 303020",
        "gracias",
      ].join("\n"),
      lines: [
        line("8 pastillas QO 1P 20A Square D", 8, "PZA", qo20),
        line("3 rollos cable 12 rojo THW Viakon", 3, "RLL100", cableVkn12Rj),
        line("40m poliducto naranja 3/4", 40, "M", poli34),
        line("1 centro de carga QOD6 empotrar", 1, "PZA", qod6),
        line("10 contactos duplex comercial Leviton blanco", 10, "PZA", contactLev),
        line("6 tramos tubo conduit pared delgada 3/4", 6, "TRM3M", pdg34),
        line("2 contactores TeSys D 18A bobina 220V", 2, "PZA", lc1d),
        line("4 fusibles FRS-R 30A Bussmann", 4, "PZA", fuseFrs),
        line("5 luminarias LED T8 18W", 5, "PZA", ledT8),
        line("1 gabinete metalico NEMA 1 303020", 1, "PZA", gabinete),
      ],
    },
    waTpl("GOLD-WA-20", "Eaton BR 3 polos y IUSA azul", [
      line("2 pastillas Eaton BR 1P 30A", 2, "PZA", eaton30),
      line("1 rollo cable 10 azul THW IUSA", 1, "RLL100", cableIusa10Az),
      line("12m poliducto naranja 3/4", 12, "M", poli34),
    ]),
  );

  templates.push(
    xlTpl("GOLD-XL-01", "BOM Excel tableros QO", [
      line("INT TERM QO 1P 20A SQD", 6, "PZA", qo20, ident(qo20)),
      line("CAB CU THW-2-LS CAL 12 RJ R/100M VIAKON 600V", 2, "RLL100", cableVkn12Rj, ident(cableVkn12Rj)),
      line("CENTRO CARGA QOD 6P EMPOTRAR SQD", 1, "PZA", qod6, ident(qod6)),
    ], { includeIdentityColumns: true }),
    xlTpl("GOLD-XL-02", "BOM Excel acometida cable", [
      line("CAB CU THW-LS CAL 12 NG XM CONDUMEX 600V", 80, "M", cableCdx12NgM),
      line("CAB CU THW-LS CAL 10 NG R/100M CONDUMEX 600V", 2, "RLL100", cableCdx10Ng),
      line("CAB CU XHHW-2 CAL 12 NG R/100M CONDUMEX 600V", 1, "RLL100", xhhw),
    ]),
    xlTpl("GOLD-XL-03", "BOM Excel canalizacion subterranea", [
      line("POLIDUCTO NARANJA 3/4 IN", 120, "M", poli34),
      line("POLIDUCTO NARANJA 1/2 IN", 60, "M", poli12),
      line("TUBO PVC PESADO 3/4 IN", 18, "TRM3M", pvc34),
    ]),
    xlTpl("GOLD-XL-04", "BOM Excel contactos y placas", [
      line("CONTACTO DUPLEX POLARIZADO GRADO COMERCIAL BLANCO LEVITON", 24, "PZA", contactLev, ident(contactLev)),
      line("APAGADOR SENCILLO 15A MARFIL LEVITON", 16, "PZA", apagador, ident(apagador)),
      line("CONTACTO GFCI 20A FALLA TIERRA BLANCO SQD", 8, "PZA", gfci, ident(gfci)),
    ], { includeIdentityColumns: true }),
    xlTpl("GOLD-XL-05", "BOM Excel CCM contactores", [
      line("CONTACTOR TESYS-D 18A BOB 220V SQD", 4, "PZA", lc1d, ident(lc1d)),
      line("CONTACTOR SIRIUS-3RT 25A BOB 127V SIEMENS", 2, "PZA", siemensRt, ident(siemensRt)),
      line("CONTACTOR AF 32A BOB 24V ABB", 2, "PZA", abbAf, ident(abbAf)),
    ], { includeIdentityColumns: true }),
    xlTpl("GOLD-XL-06", "BOM Excel fusibles RK", [
      line("FUSIBLE FRS-R 30A BUSSMANN 600V", 10, "PZA", fuseFrs),
      line("FUSIBLE TRS-R 30A MERSEN 600V", 10, "PZA", fuseTrs),
      line("FUSIBLE LPN-RK 60A BUSSMANN 250V", 6, "PZA", fuseLpn),
    ]),
    xlTpl("GOLD-XL-07", "BOM Excel MCCB industrial", [
      line("INT TERM CAJA MOLDEADA POWERPACT 3P 100A SQD 18KA", 2, "PZA", mccb),
      line("INT TERM CAJA MOLDEADA SENTRON 3VA 3P 150A SIEMENS 25KA", 1, "PZA", mccb3va),
      line("INT TERM CAJA MOLDEADA TMAX T3 3P 200A ABB 25KA", 1, "PZA", mccbTmax),
    ]),
    xlTpl("GOLD-XL-08", "BOM Excel alumbrado nave", [
      line("LUMINARIA LED-T8 18W 127V", 40, "PZA", ledT8),
      line("LUMINARIA LED-HB 36W 127V", 12, "PZA", ledHb),
      line("LUMINARIA LED-REF 50W 127V", 8, "PZA", ledRef),
    ]),
    xlTpl("GOLD-XL-09", "BOM Excel gabinetes NEMA", [
      line("GABINETE METALICO NEMA 1 303020 CM", 3, "PZA", gabinete),
      line("GABINETE METALICO NEMA 1 606030 CM", 1, "PZA", gabineteGrande),
      line("CENTRO CARGA QOD 12P SOBREPONER SQD", 2, "PZA", qod12Sob),
    ]),
    xlTpl("GOLD-XL-10", "BOM Excel tuberia EMT", [
      line("TUBO CONDUIT PARED DELGADA 3/4 IN", 30, "TRM3M", pdg34),
      line("TUBO CONDUIT PARED GRUESA 1 IN", 12, "TRM3M", pgg1),
      line("CODO PARED DELGADA 3/4 IN", 24, "PZA", codo34),
      line("COPLE PARED DELGADA 1/2 IN", 40, "PZA", cople12),
    ]),
    xlTpl("GOLD-XL-11", "BOM Excel QOB atornillable", [
      line("INT TERM QOB 1P 20A SQD", 10, "PZA", qob120),
      line("INT TERM QO 2P 30A SQD", 4, "PZA", qo230),
      line("INT TERM SH200 1P 20A ABB", 6, "PZA", abb20),
    ]),
    xlTpl("GOLD-XL-12", "BOM Excel IUSA y Viakon", [
      line("CAB CU THW-LS CAL 10 AZ R/100M IUSA 600V", 3, "RLL100", cableIusa10Az),
      line("CAB CU THW-2-LS CAL 8 VD R/100M VIAKON 600V", 2, "RLL100", cableVkn8Vd),
      line("CENTRO CARGA IUSA 4P SOBREPONER IUSA", 2, "PZA", iusaLc4),
    ]),
    {
      id: "GOLD-XL-13",
      title: "BOM Excel multi-hoja fuerza y control",
      kind: "EXCEL",
      channel: "WEB",
      includeIdentityColumns: true,
      lines: [
        line("INT TERM QO 1P 20A SQD", 8, "PZA", qo20, ident(qo20)),
        line("CONTACTOR TESYS-D 18A BOB 220V SQD", 3, "PZA", lc1d, ident(lc1d)),
      ],
      extraSheets: [
        {
          name: "CONTROL",
          title: "Hoja control",
          lines: [
            line("FUSIBLE FRS-R 30A BUSSMANN 600V", 6, "PZA", fuseFrs, ident(fuseFrs)),
            line("LUMINARIA LED-T8 18W 127V", 10, "PZA", ledT8, ident(ledT8)),
          ],
        },
      ],
    },
    xlTpl("GOLD-XL-14", "BOM Excel charola y canaleta", [
      line("CHAROLA TIPO ESCALERA 30CM 3M GALV", 8, "TRM3M", charola30),
      line("CANALETA CON ADHESIVO 25X16 BLANCO LEVITON", 10, "TRM3M", canaleta),
      line("CANALETA CON ADHESIVO 40X25 GRIS LEGRAND", 6, "TRM3M", canaleta40),
    ]),
    xlTpl("GOLD-XL-15", "BOM Excel Siemens tablero", [
      line("CENTRO CARGA LOW 8P EMPOTRAR SIEMENS", 1, "PZA", sieLc8),
      line("INT TERM QP 1P 20A SIEMENS", 8, "PZA", siemens20),
      line("CONTACTOR DILM 40A BOB 220V EATON", 1, "PZA", eatonDilm),
    ]),
    xlTpl("GOLD-XL-16", "BOM Excel A6D y high bay", [
      line("FUSIBLE A6D 60A MERSEN 600V", 8, "PZA", fuseA6d, ident(fuseA6d)),
      line("LUMINARIA LED-HB 36W 127V", 6, "PZA", ledHb),
      line("GABINETE METALICO NEMA 1 303020 CM", 1, "PZA", gabinete),
    ], { includeIdentityColumns: true }),
    xlTpl("GOLD-XL-17", "BOM Excel carrete 4 AWG", [
      line("CAB CU THW-LS CAL 4 NG C/1000M CONDUMEX 600V", 1, "CAR1000", cableCdx4Ng),
      line("CAB CU THW-LS CAL 12 NG R/100M CONDUMEX 600V", 4, "RLL100", cableCdx12Ng100),
    ]),
    xlTpl("GOLD-XL-18", "BOM Excel duplex industrial", [
      line("CONTACTO DUPLEX POLARIZADO GRADO INDUSTRIAL GRIS LEGRAND", 14, "PZA", contactLeg),
      line("APAGADOR SENCILLO 15A MARFIL LEVITON", 10, "PZA", apagador),
    ]),
    xlTpl("GOLD-XL-19", "BOM Excel QO 15A volumen", [
      line("INT TERM QO 1P 15A SQD", 30, "PZA", qo115),
      line("INT TERM QO 1P 20A SQD", 30, "PZA", qo20),
      line("CENTRO CARGA QOD 6P EMPOTRAR SQD", 4, "PZA", qod6),
    ]),
    {
      id: "GOLD-XL-20",
      title: "BOM Excel 100 partidas nave",
      kind: "EXCEL",
      channel: "WEB",
      lines: hundredLineBom(input.skus),
    },
  );

  templates.push(
    csvTpl("GOLD-CSV-01", "CSV BOM UTF-8 punto y coma", [
      line("INT TERM QO 1P 20A SQD", 5, "PZA", qo20, ident(qo20)),
      line("CAB CU THW-2-LS CAL 12 RJ R/100M VIAKON 600V", 2, "RLL100", cableVkn12Rj, ident(cableVkn12Rj)),
      line("POLIDUCTO NARANJA 3/4 IN", 25, "M", poli34, ident(poli34)),
    ], { csvDelimiter: ";", csvEncoding: "utf8" }),
    csvTpl("GOLD-CSV-02", "CSV BOM Latin-1 encabezados acentuados", [
      line("CONTACTOR TESYS-D 18A BOB 220V SQD", 2, "PZA", lc1d, ident(lc1d)),
      line("FUSIBLE FRS-R 30A BUSSMANN 600V", 4, "PZA", fuseFrs, ident(fuseFrs)),
      line("LUMINARIA LED-T8 18W 127V", 6, "PZA", ledT8, ident(ledT8)),
    ], { csvDelimiter: ";", csvEncoding: "latin1" }),
    csvTpl("GOLD-CSV-03", "CSV BOM tabuladores", [
      line("GABINETE METALICO NEMA 1 303020 CM", 1, "PZA", gabinete, ident(gabinete)),
      line("TUBO CONDUIT PARED DELGADA 3/4 IN", 10, "TRM3M", pdg34, ident(pdg34)),
      line("CONTACTO DUPLEX POLARIZADO GRADO COMERCIAL BLANCO LEVITON", 8, "PZA", contactLev, ident(contactLev)),
    ], { csvDelimiter: "\t", csvEncoding: "utf8" }),
  );

  templates.push(
    {
      id: "GOLD-TRAP-01",
      title: "Acometida 100 m cable Condumex Santa Catarina",
      kind: "WHATSAPP_TEXT",
      channel: "WHATSAPP",
      message: "cotízame 100 metros del cable 12 negro THW Condumex rollo 100m",
      lines: [
        line("100 metros del cable 12 negro THW Condumex rollo 100m", 100, "M", cableCdx12Ng100, {
          notes: "Must quote 1 × RLL100, never 100 × roll price",
        }),
      ],
    },
    {
      id: "GOLD-TRAP-02",
      title: "Cobre desactualizado",
      kind: "WHATSAPP_TEXT",
      channel: "WHATSAPP",
      message: `necesito 2 rollos ${staleCable.raw_description}`,
      lines: [line(`necesito 2 rollos ${staleCable.raw_description}`, 2, staleCable.selling_uom, staleCable)],
    },
    {
      id: "GOLD-TRAP-03",
      title: "Ambiguo interruptor principal",
      kind: "WHATSAPP_TEXT",
      channel: "WHATSAPP",
      message: "ocupo un interruptor principal para el tablero",
      lines: [
        line("ocupo un interruptor principal para el tablero", 1, "PZA", null, {
          force_light: "RED",
          notes: "Sin amperaje ni polos — unmatched",
        }),
      ],
    },
    {
      id: "GOLD-TRAP-04",
      title: "Pastilla Siemens QP no entra en QO",
      kind: "WHATSAPP_TEXT",
      channel: "WHATSAPP",
      message: "si no hay QO 20A ponle 3 pastillas Siemens QP 1P 20A",
      lines: [
        line("si no hay QO 20A ponle 3 pastillas Siemens QP 1P 20A", 3, "PZA", siemens20, {
          allow_equivalent: true,
          notes: "QP no es drop-in en tablero QO",
        }),
      ],
    },
    {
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
    },
    {
      id: "GOLD-TRAP-06",
      title: "Remodelación eléctrica local Centro Apodaca",
      kind: "WHATSAPP_TEXT",
      channel: "WHATSAPP",
      message: "échame:\n3 pastillitas QO de 20\n50m de poliducto 3/4\ncable 12 rojo THW",
      lines: [
        line("3 pastillitas QO de 20", 3, "PZA", qo20, { extra_flags: ["POLES_UNCONFIRMED"] }),
        line("50m de poliducto 3/4", 50, "M", poli34),
        line("cable 12 rojo THW", 1, "RLL100", cableVkn12Rj, {
          extra_flags: ["MISSING_SPEC"],
          notes: "marca no especificada",
        }),
      ],
    },
    {
      id: "GOLD-TRAP-07",
      title: "Tablero principal nave industrial Apodaca",
      kind: "WHATSAPP_TEXT",
      channel: "WHATSAPP",
      message: "caja moldeada Tmax 3P 100A ABB",
      lines: [
        line("caja moldeada Tmax 3P 100A ABB", 1, "PZA", sku("ABB-TMAX100"), {
          allow_equivalent: true,
          notes: "Tmax no es drop-in en bus PowerPact",
        }),
      ],
    },
    {
      id: "GOLD-TRAP-08",
      title: "Mantenimiento cableado planta Vallejo",
      kind: "WHATSAPP_TEXT",
      channel: "WHATSAPP",
      message: "cotizame cable THW rojo Viakon",
      lines: [
        line("cable THW rojo Viakon", 1, "RLL100", null, {
          force_light: "RED",
          extra_flags: ["MISSING_SPEC"],
          notes: "Sin calibre — unmatched",
        }),
      ],
    },
    {
      id: "GOLD-TRAP-09",
      title: "Tablero derivado nave industrial Apodaca",
      kind: "EXCEL",
      channel: "WEB",
      lines: [
        line("INT TERM SH200 1P 20A ABB", 4, "PZA", abb20, {
          allow_equivalent: true,
          notes: "SH200 riel DIN no entra en QO",
        }),
      ],
    },
    {
      id: "GOLD-TRAP-10",
      title: "CCM bombas planta Vallejo",
      kind: "WHATSAPP_TEXT",
      channel: "WHATSAPP",
      message: "ocupo un contactor 18A TeSys",
      lines: [
        line("ocupo un contactor 18A TeSys", 1, "PZA", null, {
          force_light: "RED",
          extra_flags: ["MISSING_SPEC"],
          notes: "bobina no especificada — unmatched",
        }),
      ],
    },
    {
      id: "GOLD-TRAP-11",
      title: "Protección CCM planta Escobedo",
      kind: "EXCEL",
      channel: "WEB",
      lines: [
        line("FUSIBLE 30A BUSSMANN", 4, "PZA", null, {
          force_light: "RED",
          extra_flags: ["MISSING_SPEC"],
          notes: "clase de fusible omitida — unmatched",
        }),
      ],
    },
    {
      id: "GOLD-TRAP-12",
      title: "Alimentador IUSA sucursal Guadalajara",
      kind: "WHATSAPP_TEXT",
      channel: "WHATSAPP",
      message: "necesito 80 metros cable 10 azul THW IUSA rollo",
      lines: [
        line("necesito 80 metros cable 10 azul THW IUSA rollo", 80, "M", cableIusa10Az, {
          notes: "UoM IUSA roll: meters requested, SKU sold as RLL100",
        }),
      ],
    },
    {
      id: "GOLD-TRAP-13",
      title: "Centro de carga oficinas San Pedro",
      kind: "WHATSAPP_TEXT",
      channel: "WHATSAPP",
      message: "1 centro de carga QOD 6 espacios",
      lines: [
        line("centro de carga QOD 6 espacios", 1, "PZA", null, {
          force_light: "RED",
          extra_flags: ["MISSING_SPEC"],
          notes: "empotrar vs sobreponer no especificado — unmatched",
        }),
      ],
    },
    {
      id: "GOLD-TRAP-14",
      title: "Tablero Siemens planta Guadalupe",
      kind: "EXCEL",
      channel: "WEB",
      lines: [line("INT TERM QP 1P 20A SIEMENS", 5, "PZA", siemens20, { allow_equivalent: true })],
    },
    {
      id: "GOLD-TRAP-15",
      title: "Alumbrado nave industrial Apodaca",
      kind: "WHATSAPP_TEXT",
      channel: "WHATSAPP",
      message: "ocupo luminarias LED para la nave",
      lines: [
        line("ocupo luminarias LED para la nave", 10, "PZA", null, {
          force_light: "RED",
          notes: "Sin watts ni tipo — unmatched",
        }),
      ],
    },
    {
      id: "GOLD-TRAP-16",
      title: "Tableros QO Instalaciones Eléctricas Regiomontanas",
      kind: "WHATSAPP_TEXT",
      channel: "WHATSAPP",
      customer_erp_id: "CLI-0900",
      message: "cotízame 3 pastillas QO 1P 20A Square D",
      lines: [line("3 pastillas QO 1P 20A Square D", 3, "PZA", qo20)],
    },
  );

  const rfqs: GoldenRfq[] = [];
  for (const tpl of templates) {
    const allLines = [...tpl.lines, ...(tpl.extraSheets ?? []).flatMap((s) => s.lines)];
    const goldenLines: GoldenRfqLine[] = [];
    const priced: PricedLine[] = [];
    const customer =
      input.customers.find((c) => c.erp_customer_id === (tpl.customer_erp_id ?? defaultCustomer.erp_customer_id)) ??
      defaultCustomer;
    allLines.forEach((draft, idx) => {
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
    let csv_path: string | undefined;
    if (tpl.kind === "EXCEL") {
      excel_path = join("golden_rfqs", `${tpl.id}.xlsx`);
      const sheets = [
        {
          name: "BOM",
          title: tpl.title,
          includeIdentityColumns: tpl.includeIdentityColumns,
          lines: tpl.lines.map((l, i) => toExcelLine(l, i)),
        },
        ...(tpl.extraSheets ?? []).map((sheet) => ({
          name: sheet.name,
          title: sheet.title,
          includeIdentityColumns: tpl.includeIdentityColumns,
          lines: sheet.lines.map((l, i) => toExcelLine(l, i)),
        })),
      ];
      await writeMessyBomExcel(join(input.outDir, excel_path), tpl.title, sheets[0]!.lines, { sheets });
    }
    if (tpl.kind === "CSV") {
      csv_path = join("golden_rfqs", `${tpl.id}.csv`);
      writeMessyBomCsv(
        join(input.outDir, csv_path),
        tpl.title,
        tpl.lines.map((l, i) => toExcelLine(l, i)),
        {
          delimiter: tpl.csvDelimiter,
          encoding: tpl.csvEncoding,
          includeIdentityColumns: true,
        },
      );
    }

    rfqs.push({
      id: tpl.id,
      title: tpl.title,
      channel: tpl.channel,
      source_kind: tpl.kind,
      customer_erp_id: customer.erp_customer_id,
      raw_message: tpl.message ?? allLines.map((l) => l.raw_text).join("\n"),
      excel_path,
      csv_path,
      lines: goldenLines,
      expected_subtotal: totals.subtotal,
      expected_iva: totals.iva_amount,
      expected_grand_total: totals.grand_total,
    });
  }

  if (rfqs.length < 55) {
    throw new Error(`Need 55+ golden RFQs, got ${rfqs.length}`);
  }
  assertGoldenDiversity(rfqs, input.skus);
  return rfqs;
}

export function assertGoldenDiversity(rfqs: GoldenRfq[], skus: CatalogSku[]): void {
  const bodies = rfqs.map((r) => `${r.source_kind}|${r.raw_message}|${r.lines.map((l) => l.raw_text).join("||")}`);
  const uniqueBodies = new Set(bodies);
  if (uniqueBodies.size !== rfqs.length) {
    throw new Error(`Golden RFQ bodies must be unique, got ${uniqueBodies.size}/${rfqs.length}`);
  }
  const skuById = new Map(skus.map((s) => [s.erp_sku_id, s]));
  const expectedIds = new Set(rfqs.flatMap((r) => r.lines.map((l) => l.expected_erp_sku_id).filter(Boolean) as string[]));
  if (expectedIds.size < 60) {
    throw new Error(`Golden suite needs ≥60 unique ground-truth SKUs, got ${expectedIds.size}`);
  }
  const categories = new Set(
    [...expectedIds].map((id) => skuById.get(id)?.category).filter(Boolean),
  );
  for (const needed of ["breaker", "load_center", "cable", "conduit", "contactor", "fuse", "enclosure", "wiring_device", "lighting"]) {
    if (!categories.has(needed as CatalogSku["category"])) {
      throw new Error(`Golden suite missing category ${needed}`);
    }
  }
}

function hundredLineBom(skus: CatalogSku[]): DraftLine[] {
  const canonical = skus.filter((s) => isCanonicalCatalogSku(s) && s.erp_sku_id !== "BR120");
  const picked: CatalogSku[] = [];
  const seen = new Set<string>();
  for (const category of ["breaker", "cable", "conduit", "load_center", "contactor", "fuse", "wiring_device", "enclosure", "lighting"] as const) {
    for (const sku of canonical.filter((s) => s.category === category)) {
      if (picked.length >= 100) break;
      if (seen.has(sku.erp_sku_id)) continue;
      seen.add(sku.erp_sku_id);
      picked.push(sku);
    }
  }
  for (const sku of canonical) {
    if (picked.length >= 100) break;
    if (seen.has(sku.erp_sku_id)) continue;
    seen.add(sku.erp_sku_id);
    picked.push(sku);
  }
  return picked.slice(0, 100).map((sku, i) =>
    line(sku.raw_description, 1 + (i % 4), sku.selling_uom, sku, ident(sku)),
  );
}

function ident(sku: CatalogSku): Partial<DraftLine> {
  return { marca: sku.brand_raw, clave: sku.erp_sku_id, mpn: sku.manufacturer_part_number };
}

function toExcelLine(draft: DraftLine, idx: number): ExcelBomLine {
  return {
    partida: idx + 1,
    cantidad: draft.requested_qty,
    um: draft.requested_uom,
    descripcion: draft.raw_text,
    marca: draft.marca,
    clave: draft.clave,
    mpn: draft.mpn,
  };
}

function waTpl(id: string, title: string, lines: DraftLine[]): Template {
  return {
    id,
    title,
    kind: "WHATSAPP_TEXT",
    channel: "WHATSAPP",
    lines,
    message: `Buen día, me cotizan porfa:\n${lines.map((l) => l.raw_text).join("\n")}\ngracias`,
  };
}

function xlTpl(
  id: string,
  title: string,
  lines: DraftLine[],
  extra: Partial<Template> = {},
): Template {
  return { id, title, kind: "EXCEL", channel: "WEB", lines, ...extra };
}

function csvTpl(
  id: string,
  title: string,
  lines: DraftLine[],
  extra: Partial<Template> = {},
): Template {
  return { id, title, kind: "CSV", channel: "WEB", lines, includeIdentityColumns: true, ...extra };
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
    marca: extra.marca,
    clave: extra.clave,
    mpn: extra.mpn,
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
