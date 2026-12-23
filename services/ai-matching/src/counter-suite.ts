/** What a good counter rep would still ask before quoting the line. */
export type CounterQuestion =
  | "cantidad"
  | "unidad"
  | "medida"
  | "calibre"
  | "color"
  | "marca"
  | "tipo"
  | "grado"
  | "polos"
  | "amperes"
  | "montaje"
  | "bobina"
  | "producto";

export interface CounterLine {
  /** The words in the message that ask for this product. */
  said: string;
  /**
   * Expected ERP description. Null with no question: the demo catalog does not carry it, so
   * nothing may be offered. Null with questions: too vague to name a product yet.
   */
  sku: RegExp | null;
  /** Null when the message does not state it. */
  qty: number | null;
  /** Null when the unit is not stated or is itself the question. */
  uom: string | null;
  /** Empty when the line can be quoted as written. */
  ask: CounterQuestion[];
  /** What the buyer accepts instead. */
  alt?: string;
}

export interface CounterMessage {
  id: string;
  /** Several entries when the buyer sent the order in pieces. */
  message: string | string[];
  lines: CounterLine[];
  /** What the rep must know that is not a product. */
  notes: string[];
}

export function counterText(message: CounterMessage): string {
  return typeof message.message === "string" ? message.message : message.message.join("\n");
}

// Units as the reader names them. CAJA is any box: how many pieces it holds is a question.
export const PZA = "PZA";
export const M = "M";
export const ROLLO = "RLL100";
export const CARRETE = "CAR1000";
export const TRAMO = "TRM3M";
export const CAJA = "CJA10";
export const PAQUETE = "PAQUETE";

export function line(
  said: string,
  sku: RegExp | null,
  qty: number | null,
  uom: string | null,
  ask: CounterQuestion[] = [],
  alt?: string,
): CounterLine {
  return { said, sku, qty, uom, ask, ...(alt ? { alt } : {}) };
}

export function msg(
  id: string,
  message: string | string[],
  lines: CounterLine[],
  notes: string[] = [],
): CounterMessage {
  return { id, message, lines, notes };
}

// Expected ERP descriptions. An omitted color or brand accepts any.
const ANY_COLOR = "(?:NG|RJ|BL|VD|AZ)";
export const thw = (gauge: string, color = ANY_COLOR, brand = ""): RegExp =>
  new RegExp(`\\bTHW\\S* CAL ${gauge} ${color} .*${brand}`);
export const xhhw = (gauge: string, color = ANY_COLOR, brand = ""): RegExp =>
  new RegExp(`\\bXHHW\\S* CAL ${gauge} ${color} .*${brand}`);
export const breaker = (series: string, poles: string, amps: number): RegExp =>
  new RegExp(`\\b${series} ${poles}P ${amps}A\\b`);
export const molded = (series: string, amps: number): RegExp =>
  new RegExp(`CAJA MOLDEADA .*${series}.* 3P ${amps}A\\b`);
export const loadCenter = (series: string, spaces: number, mount = "(?:EMPOTRAR|SOBREPONER)"): RegExp =>
  new RegExp(`CENTRO CARGA ${series} ${spaces}P ${mount}`);
export const contactor = (series: string, amps: number, coil = "\\d+"): RegExp =>
  new RegExp(`CONTACTOR ${series} ${amps}A BOB ${coil}V`);
export const fuse = (fuseClass: string, amps: number): RegExp => new RegExp(`FUSIBLE ${fuseClass} ${amps}A\\b`);
export const outlet = (grade: string, color = "", brand = ""): RegExp =>
  new RegExp(`CONTACTO DUPLEX .*GRADO ${grade} ${color}.*${brand}`);
export const gfci = (color = "", brand = ""): RegExp => new RegExp(`CONTACTO GFCI .*${color}.*${brand}`);
export const toggle = (kind: "SENCILLO" | "3 VIAS", color = "", brand = ""): RegExp =>
  new RegExp(`APAGADOR ${kind} 15A ${color}.*${brand}`);
export const plate = (color = "", brand = ""): RegExp => new RegExp(`PLACA NYLON .*${color}.*${brand}`);
export const duct = (size: string, color = "", brand = ""): RegExp =>
  new RegExp(`CANALETA .*${size} ${color}.*${brand}`);
export const thinWall = (size: string): RegExp => new RegExp(`TUBO CONDUIT PARED DELGADA ${size} IN`);
export const thickWall = (size: string): RegExp => new RegExp(`TUBO CONDUIT PARED GRUESA ${size} IN`);
export const pvc = (size: string): RegExp => new RegExp(`TUBO PVC PESADO ${size} IN`);
export const poly = (size: string): RegExp => new RegExp(`POLIDUCTO NARANJA (?:ROLLO )?${size} IN`);
export const coupling = (size: string): RegExp => new RegExp(`COPLE PARED DELGADA ${size} IN`);
export const connector = (size: string): RegExp => new RegExp(`CONECTOR PARED DELGADA ${size} IN`);
export const elbow = (size: string): RegExp => new RegExp(`CODO PARED DELGADA ${size} IN`);
/** Fittings carry the size in millimetres and come in several finishes. */
export const fitting = (name: string, mm: number): RegExp => new RegExp(`${name}.* ${mm}MM`);
export const lamp = (kind: string, watts: number): RegExp => new RegExp(`LUMINARIA ${kind} ${watts}W`);
export const screw = (size: string): RegExp => new RegExp(`TORNILLO AUTORROSCANTE ${size}(?![\\w/-])`);
export const woodScrew = (size: string): RegExp => new RegExp(`PIJA ${size}(?![\\w/-])`);
export const anchor = (size: string): RegExp => new RegExp(`TAQUETE PLASTICO ${size}(?![\\w/-])`);
