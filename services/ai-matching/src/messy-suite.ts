import type { TrafficLight } from "@voltquote/schema";

export interface MessyExpectedLine {
  /** Quantity read from the text. Null means the text does not state it. */
  qty: number | null;
  uom?: string;
  lights: TrafficLight[];
  /** Expected ERP description, or null when nothing may be matched. */
  sku?: RegExp | null;
}

export interface MessyPhrase {
  message: string;
  lines: MessyExpectedLine[];
}

const NOT_GREEN: TrafficLight[] = ["YELLOW", "RED"];
const NO_MATCH = { lights: ["RED"] as TrafficLight[], sku: null };

/** Counter phrases that used to produce wrong GREEN lines, plus phrases that must keep working. */
export const MESSY_PHRASES: MessyPhrase[] = [
  // Products outside the known categories never match on a shared number.
  { message: "1 transformador 45 kva 220/127", lines: [{ qty: 1, ...NO_MATCH }] },
  { message: "cinta super 33", lines: [{ qty: null, lights: ["YELLOW"], sku: /SUPER 33/ }] },
  { message: "multimetro fluke 117", lines: [{ qty: null, ...NO_MATCH }] },
  { message: "foco led 9w 10 pza", lines: [{ qty: 10, uom: "PZA", ...NO_MATCH }] },
  { message: "3 chalupas", lines: [{ qty: 3, lights: NOT_GREEN }] },
  { message: "5 clavijas leviton", lines: [{ qty: 5, ...NO_MATCH }] },
  { message: "10 abrazaderas para tubo conduit 3/4", lines: [{ qty: 10, ...NO_MATCH }] },
  { message: "5 zapatas para cable 2/0 condumex", lines: [{ qty: 5, ...NO_MATCH }] },

  // Quantities.
  { message: "pastillas qo 1p 20a x 6", lines: [{ qty: 6, uom: "PZA", lights: ["GREEN"], sku: /QO 1P 20A/ }] },
  { message: "pastillas qo 1p 20a x6", lines: [{ qty: 6, uom: "PZA", lights: ["GREEN"], sku: /QO 1P 20A/ }] },
  { message: "pastilla qo 1p 20a 6", lines: [{ qty: 6, lights: ["GREEN"], sku: /QO 1P 20A/ }] },
  { message: "pastilla qo 1p 20a", lines: [{ qty: null, lights: ["YELLOW"], sku: /QO 1P 20A/ }] },
  { message: "1 caja pastilla QO", lines: [{ qty: 1, uom: "CJA10", lights: NOT_GREEN }] },
  { message: "1 caja pastilla QO 1p 20a", lines: [{ qty: 1, uom: "CJA10", lights: ["YELLOW"], sku: /QO 1P 20A/ }] },
  { message: "1 paquete pastillas QO 1p 20a", lines: [{ qty: 1, uom: "PAQUETE", lights: NOT_GREEN }] },
  { message: "apagadores sencillos leviton marfil 12", lines: [{ qty: 12, lights: ["GREEN"], sku: /APAGADOR SENCILLO 15A MARFIL/ }] },
  { message: "apagadores 12", lines: [{ qty: 12, lights: ["YELLOW"], sku: /APAGADOR/ }] },
  { message: "contacto duplex comercial leviton blanco 20", lines: [{ qty: null, lights: NOT_GREEN }] },
  { message: "1,500 m cable 12", lines: [{ qty: 1500, uom: "M", lights: NOT_GREEN }] },
  { message: "1,500 m cable 12 negro thw condumex", lines: [{ qty: 1500, uom: "M", lights: NOT_GREEN, sku: /CAL 12 NG/ }] },
  { message: "1 500 m cable 12 negro thw condumex", lines: [{ qty: 500, uom: "M", lights: NOT_GREEN }] },
  { message: "1/2 rollo cable 14", lines: [{ qty: 0.5, uom: "RLL100", lights: NOT_GREEN, sku: /CAL 14/ }] },
  { message: "cable 14 negro thw condumex 1/2 rollo", lines: [{ qty: 0.5, uom: "RLL100", lights: ["GREEN"], sku: /CAL 14 NG/ }] },
  { message: "2 1/2 rollos cable 12 negro thw condumex", lines: [{ qty: 2.5, uom: "RLL100", lights: ["GREEN"], sku: /CAL 12 NG/ }] },
  { message: "2.5 rollos cable 12 negro thw condumex", lines: [{ qty: 2.5, uom: "RLL100", lights: ["GREEN"], sku: /CAL 12 NG/ }] },
  { message: "2,5 rollos cable 12 negro thw condumex", lines: [{ qty: 2.5, uom: "RLL100", lights: ["GREEN"], sku: /CAL 12 NG/ }] },
  { message: "rollo y medio cable 12 negro thw condumex", lines: [{ qty: 1.5, uom: "RLL100", lights: ["GREEN"], sku: /CAL 12 NG/ }] },
  { message: "cable 12 rollo negro thw condumex", lines: [{ qty: null, uom: "RLL100", lights: ["YELLOW"], sku: /CAL 12 NG/ }] },
  { message: "12 pzas pastilla qo 1p 20a", lines: [{ qty: 12, uom: "PZA", lights: ["GREEN"], sku: /QO 1P 20A/ }] },
  { message: "20 tramos tubo conduit pared delgada 3/4", lines: [{ qty: 20, uom: "TRM3M", lights: ["GREEN"], sku: /TUBO CONDUIT PARED DELGADA 3\/4/ }] },

  // Gauges and sizes are not quantities, and quantities are not sizes.
  { message: "50 m cable 1/0 negro thw condumex", lines: [{ qty: 50, uom: "M", lights: ["GREEN"], sku: /CAL 1\/0 NG/ }] },
  { message: "cable 2/0 negro thw condumex", lines: [{ qty: null, lights: ["YELLOW"], sku: /CAL 2\/0 NG/ }] },
  { message: "10 coples pared delgada 1/2 pulgada", lines: [{ qty: 10, lights: ["GREEN"], sku: /COPLE PARED DELGADA 1\/2/ }] },
  { message: "coples pared delgada 1/2 pulgada", lines: [{ qty: null, lights: ["YELLOW"], sku: /COPLE PARED DELGADA 1\/2/ }] },
  { message: "2 coples pared delgada 3/4", lines: [{ qty: 2, lights: ["GREEN"], sku: /COPLE PARED DELGADA 3\/4/ }] },
  { message: "10 codos pared delgada 1 1/2", lines: [{ qty: 10, lights: ["GREEN", "YELLOW"], sku: /CODO PARED DELGADA 1-1\/2/ }] },
  { message: "codos pared delgada 3/4 x 6", lines: [{ qty: 6, lights: ["GREEN"], sku: /CODO PARED DELGADA 3\/4/ }] },
  { message: "50 m poliducto naranja", lines: [{ qty: 50, uom: "M", lights: ["YELLOW"], sku: /POLIDUCTO/ }] },

  // WhatsApp noise is not material. Possible products always stay.
  {
    message: "Hola buen dia\nTel 81 1234 5678\nnecesito para mañana\nAv. Constitución 1200 Col. Centro\n3 pastillas QO 1p 20a",
    lines: [{ qty: 3, lights: ["GREEN"], sku: /QO 1P 20A/ }],
  },
  { message: "hola necesito cinta aislante", lines: [{ qty: null, lights: NOT_GREEN }] },
  { message: "pedido: 3 transformadores 45 kva", lines: [{ qty: 3, ...NO_MATCH }] },
  {
    message: "50m poliducto naranja 3/4, 10 codos pared delgada 3/4",
    lines: [
      { qty: 50, uom: "M", lights: ["GREEN"], sku: /POLIDUCTO NARANJA 3\/4/ },
      { qty: 10, uom: "PZA", lights: ["GREEN"], sku: /CODO PARED DELGADA 3\/4/ },
    ],
  },
  { message: "6 pastillas qo, 2 polos, 30 amp", lines: [{ qty: 6, lights: ["GREEN"], sku: /QO 2P 30A/ }] },

  // Spoken sizes, gauge order, load centers, notes, couplings.
  { message: "50 mt tubo de media", lines: [{ qty: 50, uom: "M", lights: NOT_GREEN, sku: /1\/2 IN/ }] },
  { message: "tubo conduit de media pared delgada", lines: [{ qty: null, lights: NOT_GREEN, sku: /PARED DELGADA 1\/2/ }] },
  { message: "tubo conduit de tres cuartos pared delgada", lines: [{ qty: null, lights: NOT_GREEN, sku: /PARED DELGADA 3\/4/ }] },
  { message: "100 m cable thw 12", lines: [{ qty: 100, uom: "M", lights: NOT_GREEN, sku: /CAL 12/ }] },
  { message: "cable 12 thw", lines: [{ qty: null, lights: NOT_GREEN, sku: /CAL 12/ }] },
  { message: "centro de carga qo 12 espacios", lines: [{ qty: null, lights: ["RED"], sku: null }] },
  { message: "gracias, mándenlo al whatsapp", lines: [] },
  { message: "porfa para la obra de Apodaca", lines: [] },
  { message: "me urge pa mañana", lines: [] },
  { message: "si no hay cal 12 mándame cal 10", lines: [] },
  {
    message: "tubos conduit pared delgada 3/4 con coples",
    lines: [
      { qty: null, lights: NOT_GREEN, sku: /TUBO CONDUIT PARED DELGADA 3\/4/ },
      { qty: null, lights: NOT_GREEN, sku: /COPLE PARED DELGADA 3\/4/ },
    ],
  },
  { message: "2 pinzas d electricista klein", lines: [{ qty: 2, lights: NOT_GREEN, sku: /PINZA ELECTRICISTA .*KLEIN/ }] },
  { message: "tubo conduit de 3/4 15 tramos", lines: [{ qty: 15, uom: "TRM3M", lights: NOT_GREEN, sku: /TUBO CONDUIT PARED (?:DELGADA|GRUESA) 3\/4/ }] },
  { message: "10 pastillas qo 1x15\nperdon\nque sean 8", lines: [{ qty: 8, lights: ["GREEN"], sku: /QO 1P 15A/ }] },
  { message: "4 codos pared delgada 1/2\n4 codos pared delgada 3/4\nlos de 1/2 ya no, cancelalos", lines: [{ qty: 4, lights: ["GREEN"], sku: /CODO PARED DELGADA 3\/4/ }] },
  { message: "3 apagador d escalera blanco leviton", lines: [{ qty: 3, lights: ["GREEN", "YELLOW"], sku: /APAGADOR 3 VIAS .*BLANCO LEVITON/ }] },
];
