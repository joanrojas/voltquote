import { stripAccents } from "./normalize.js";
import { productNoun } from "./products.js";

/**
 * Words that carry no material. A line is chat only when every word is here:
 * one unknown word keeps the line, because it could be a product.
 */
const CHAT_WORDS = new Set(
  `hola hey oye oiga buen buena buenas buenos dia dias tarde tardes noche noches que onda tal como esta estan
  inge ingeniero ing arq arquitecto lic jefe amigo amigos estimado estimados sr sra senor senora don
  gracias saludos saludo por favor porfa porfavor urgente urgentes urge urgen me nos le les lo la los las te se mi mis su sus
  necesito necesitamos necesitaria ocupo ocupamos quiero queremos requiero requerimos puedes pueden podrias podrian
  para manana hoy ahorita ahora lunes martes miercoles jueves viernes sabado domingo semana mes proxima proximo viene siguiente pasado
  entrega entregas entregan entregar entregarian envio envios envian enviar mandan mandar mandame manden mande recoger recojo paso pasamos
  a al en de del el y e o u es son seria seran si no ya con sin un una unos unas esto eso este ese esta tambien muy mas menos
  cotiza cotizas cotizan cotizame cotizar cotizarme cotizacion cotizaciones precio precios costo costos das dan dame dar pasa pasas pasame
  existencia existencias disponible disponibles disponibilidad tienen tiene tendras hay cuanto cuantos cuando cual tiempo tiempos
  quedo quedamos atento atenta atentos pendiente pendientes espero esperamos respuesta confirmas confirman confirmar avisas avisame
  material materiales pedido solicitud
  obra domicilio sucursal mostrador pago credito factura facturado transferencia efectivo iva incluido
  ok okay vale listo sale va perfecto excelente bien claro adjunto anexo lista pronto posible antes temprano hora horas hrs am pm
  echame mientras entonces luego aqui ahi alla atte atentamente cordialmente pa pal
  mandenlo mandalo mandelo mandenlos mandalos mandenos mandame perdon`
    .split(/\s+/)
    .filter(Boolean),
);

const PHONE_WORDS = new Set(["tel", "telefono", "cel", "celular", "whats", "whatsapp", "wa", "movil", "contacto", "numero", "num", "ext", "llamar", "marcar"]);
const REQUEST_VERB = /\b(?:necesit|ocup|quier|quer|requier|cotiz|mand|echa|surt|pon)\w*/;
const MONTH = "enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre";
const TIME = new RegExp(
  `\\b\\d{1,2}:\\d{2}(?:\\s*(?:am|pm|hrs?))?\\b|\\b\\d{1,2}\\s*(?:am|pm|hrs|horas)\\b|\\ba las? \\d{1,2}\\b|\\b(?:el )?\\d{1,2} de (?:${MONTH})\\b|\\b(?:antes del|para el) \\d{1,2}$`,
  "g",
);
const EMAIL = /\S+@\S+\.\S+/g;
const PHONE = /\+?\(?\d[\d\s().-]{5,}\d/;
const ADDRESS =
  /^(?:(?:entreg|envi|mand|domicilio|direccion|ubicacion)\w*(?:\s+es)?(?:\s+(?:en|a))?(?:\s+la)?\s+)?(?:calle|av|avenida|blvd|boulevard|carretera|carr|col|colonia|fracc|fraccionamiento|privada|parque industrial|cp|c p)\s+\S/;
const ADDRESS_LABEL = /^(?:domicilio|direccion|ubicacion)\s+\S/;
const INTRODUCTION = /^(?:(?:hola|buen[ao]?s?|dias|tardes|noches)\s+)*(?:soy|habla|le habla|mi nombre es|atte|atentamente)\s/;

/**
 * Urgency, delivery chat, job-site notes, and fallback-only "si no hay..."
 * sentences. A counted product order stays a line even if it starts with "si no hay".
 */
export function isQuoteNote(text: string): boolean {
  if (isChatFiller(text)) return true;
  const folded = stripAccents(text).toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!folded) return true;
  if (isFallbackOnlyCondition(folded)) return true;
  // Unknown product words stay lines: "apartarrayos para mañana".
  if (productNoun(text) || hasUnknownProductWord(folded) || /\d/.test(folded)) return false;
  if (/\b(?:me urge|urgente|pa manana|para manana|urge)\b/.test(folded)) return true;
  if (/\b(?:whatsapp|mandenlo|mandalo|mandelo|manden)\b/.test(folded)) return true;
  if (/\bobra de\b/.test(folded)) return true;
  if (/\b(?:me pasas precio|pasame precio|pasas precio|pasame el precio)\b/.test(folded)) return true;
  return /\b(?:urge|urgente|whatsapp|obra|gracias|porfa|precio)\b/.test(folded);
}

function leftoverWords(folded: string): string[] {
  return folded.split(" ").filter((word) => word && !CHAT_WORDS.has(word) && !PHONE_WORDS.has(word));
}

function hasUnknownProductWord(folded: string): boolean {
  const leftover = leftoverWords(folded);
  if (leftover.length === 0) return false;
  // "porfa para la obra de Apodaca": the only unknown word is the job-site name.
  if (/\bobra de\b/.test(folded) && leftover.length === 1) return false;
  return leftover.some((word) => word.length >= 5 && !/^(?:mandenlo|mandalo|whatsapp)$/.test(word));
}

function isFallbackOnlyCondition(folded: string): boolean {
  const idx = folded.search(/\bsi no hay\b/);
  if (idx < 0) return false;
  const before = folded.slice(0, idx).trim();
  // A product or count before "si no hay" stays a BOM line.
  if (before && (productNoun(before) || hasUnknownProductWord(before) || /\d/.test(before))) return false;
  // "si no hay QO 20A ponle 3 pastillas Siemens QP" still orders a product.
  if (/\b\d+(?:[.,]\d+)?\s*(?:pzas?|piezas?|rollos?|metros?|m|tramos?|pastillas?|cajas?)\b/.test(folded)) {
    return false;
  }
  if (productNoun(folded) && /\b(?:ponle|pon|echa|echame|necesito|quiero)\b/.test(folded) && /\d/.test(folded)) {
    return false;
  }
  return true;
}

export function isChatFiller(text: string): boolean {
  const folded = stripAccents(text).toLowerCase();
  const plain = folded.replace(/[^a-z0-9@+.:()\s-]/g, " ").replace(/\s+/g, " ").trim();
  if (!plain) return true;
  if (isPhoneLine(plain)) return true;

  const rest = plain.replace(EMAIL, " ").replace(TIME, " ").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  const words = rest.split(" ").filter(Boolean);
  if (words.every((word) => CHAT_WORDS.has(word))) return true;
  if (productNoun(text)) return false;

  if (ADDRESS.test(rest) || ADDRESS_LABEL.test(rest)) return true;
  if (/\d/.test(rest) || REQUEST_VERB.test(rest)) return false;
  if (INTRODUCTION.test(rest)) return true;
  return isGreetingWithName(text, words);
}

function isPhoneLine(plain: string): boolean {
  const label = plain.split(/[\s:.]+/).some((word) => PHONE_WORDS.has(word));
  const phone = PHONE.exec(plain)?.[0];
  const digits = phone?.replace(/\D/g, "") ?? "";
  const full = /^(?:52|521)?[2-9]\d{9}$/.test(digits);
  if (!phone || !(full || (label && digits.length >= 7))) return false;
  const words = plain
    .replace(phone, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word && !CHAT_WORDS.has(word) && !PHONE_WORDS.has(word));
  if (words.length === 0) return true;
  // "Tel 81 1234 5678 Juan Pérez": a labelled number may carry a name.
  return label && words.length <= 3 && !/\d/.test(words.join("")) && !productNoun(words.join(" "));
}

/** "Hola Juan" and "Buenas tardes inge Morales". A lower-case unknown word stays as a line. */
function isGreetingWithName(text: string, words: string[]): boolean {
  if (!/^(?:hola|hey|buen|buena|buenas|buenos|gracias|saludos|inge|ingeniero)$/.test(words[0] ?? "")) return false;
  const unknown = words.filter((word) => !CHAT_WORDS.has(word));
  const original = stripAccents(text);
  return unknown.length <= 2 && unknown.every((word) => new RegExp(`\\b${word[0]!.toUpperCase()}${word.slice(1)}\\b`).test(original));
}
