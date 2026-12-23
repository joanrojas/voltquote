import {
  anchor,
  breaker,
  CAJA,
  connector,
  contactor,
  coupling,
  duct,
  elbow,
  fitting,
  fuse,
  gfci,
  lamp,
  line,
  loadCenter,
  M,
  msg,
  outlet,
  PAQUETE,
  plate,
  poly,
  pvc,
  PZA,
  ROLLO,
  screw,
  thickWall,
  thinWall,
  thw,
  toggle,
  TRAMO,
  woodScrew,
  type CounterMessage,
} from "./counter-suite.js";

/**
 * Held-back messages. They show whether a change works on text nobody tuned for, so do not
 * write rules or prompts from them. The scorecard prints totals only, never which line failed.
 * Invented, like the rest: no real customer, phone, email or tax id.
 */
export const HELD_COUNTER_MESSAGES: CounterMessage[] = [
  msg("h001", "Buenas inge, pa hoy si se puede: 4 rollos thw 12 negro iusa, 2 rollos thw 12 blanco iusa y 1 cinta super 33", [
    line("4 rollos thw 12 negro iusa", thw("12", "NG", "IUSA"), 4, ROLLO),
    line("2 rollos thw 12 blanco iusa", thw("12", "BL", "IUSA"), 2, ROLLO),
    line("1 cinta super 33", /CINTA AISLAR SUPER 33/, 1, PZA),
  ], ["urgente para hoy"]),
  msg("h002", "me cotiza 8 pastillas qo de 1x30 y 2 de 2x20 por fa", [
    line("8 pastillas qo de 1x30", breaker("QO", "1", 30), 8, PZA),
    line("2 de 2x20", breaker("QO", "2", 20), 2, PZA),
  ], ["pide precio"]),
  msg("h003", "tendra pinza pelacable klein? quiero 1", [line("pinza pelacable klein", /PINZA PELACABLE KLEIN/, 1, PZA)], ["pide existencia"]),
  msg("h004", "buenas tardes 40 m de poliducto de 3/4 y 12 chalupas de pvc", [
    line("40 m de poliducto de 3/4", poly("3/4"), 40, M),
    line("12 chalupas de pvc", /CHALUPA PVC/, 12, PZA),
  ]),
  msg("h005", "Saludos, me aparta un centro de carga qod 20 de empotrar, paso el viernes", [
    line("un centro de carga qod 20 de empotrar", loadCenter("QOD", 20, "EMPOTRAR"), 1, PZA),
  ], ["apartar", "recoge el viernes"]),
  msg("h006", "3 rollos cable 14 blanco condumex\n3 rollos cable 14 negro condumex\n2 rollos cable 14 verde condumex\nme mandas el total con iva", [
    line("3 rollos cable 14 blanco condumex", thw("14", "BL", "CONDUMEX"), 3, ROLLO),
    line("3 rollos cable 14 negro condumex", thw("14", "NG", "CONDUMEX"), 3, ROLLO),
    line("2 rollos cable 14 verde condumex", thw("14", "VD", "CONDUMEX"), 2, ROLLO),
  ], ["pide total con IVA"]),
  msg("h007", "- 10 tubos p/delgada 1\n- 10 coples p/delgada 1\n- 20 conectores p/delgada 1\n- 6 codos p/delgada 1", [
    line("10 tubos p/delgada 1", thinWall("1"), 10, PZA),
    line("10 coples p/delgada 1", coupling("1"), 10, PZA),
    line("20 conectores p/delgada 1", connector("1"), 20, PZA),
    line("6 codos p/delgada 1", elbow("1"), 6, PZA),
  ]),
  msg("h008", "10 cajas cuadradas 1/2 galvanizadas\n10 sobretapas cuadradas\n100 pijas 8x3/4", [
    line("10 cajas cuadradas 1/2 galvanizadas", /^CAJA CUADRADA GALV 1\/2/, 10, PZA),
    line("10 sobretapas cuadradas", /SOBRETAPA CUADRADA/, 10, PZA),
    line("100 pijas 8x3/4", woodScrew("8X3/4"), 100, PZA),
  ]),
  msg("h009", "1 navaja de electricista klein\n1 guia jalacable 30m\n1 flexometro 8m", [
    line("1 navaja de electricista klein", /NAVAJA ELECTRICISTA KLEIN/, 1, PZA),
    line("1 guia jalacable 30m", /GUIA JALACABLE 30M/, 1, PZA),
    line("1 flexometro 8m", /FLEXOMETRO 8M/, 1, PZA),
  ]),
  msg("h010", "obra nueva:\n60 contactos duplex comercial blanco legrand\n40 apagadores sencillos blanco legrand\n12 apagadores 3 vias blanco legrand\n100 placas blancas legrand", [
    line("60 contactos duplex comercial blanco legrand", outlet("COMERCIAL", "BLANCO", "LEGRAND"), 60, PZA),
    line("40 apagadores sencillos blanco legrand", toggle("SENCILLO", "BLANCO", "LEGRAND"), 40, PZA),
    line("12 apagadores 3 vias blanco legrand", toggle("3 VIAS", "BLANCO", "LEGRAND"), 12, PZA),
    line("100 placas blancas legrand", plate("BLANCO", "LEGRAND"), 100, PZA),
  ]),
  msg("h011", "9 fusibles lpn-rk 60\n3 fusibles ktn-r 100", [
    line("9 fusibles lpn-rk 60", fuse("LPN-RK", 60), 9, PZA),
    line("3 fusibles ktn-r 100", fuse("KTN-R", 100), 3, PZA),
  ]),
  msg("h012", "12 lamparas led t8 18 watts, 2 reflectores led 36 watts", [
    line("12 lamparas led t8 18 watts", lamp("LED-T8", 18), 12, PZA),
    line("2 reflectores led 36 watts", lamp("LED-REF", 36), 2, PZA),
  ]),
  msg("h013", "10 tramos de pared delgada 3/4 con coples y conectores", [
    line("10 tramos de pared delgada 3/4", thinWall("3/4"), 10, TRAMO),
    line("coples", coupling("3/4"), null, null, ["cantidad"]),
    line("conectores", connector("3/4"), null, null, ["cantidad"]),
  ]),
  msg("h014", "5 chalupas galv reforzadas con 5 contactos duplex comercial marfil leviton y 5 placas marfil leviton", [
    line("5 chalupas galv reforzadas", /CHALUPA GALV REFORZADA/, 5, PZA),
    line("5 contactos duplex comercial marfil leviton", outlet("COMERCIAL", "MARFIL", "LEVITON"), 5, PZA),
    line("5 placas marfil leviton", plate("MARFIL", "LEVITON"), 5, PZA),
  ]),
  msg("h015", "un rollo del 10 negro y otro del 10 blanco, thw viakon", [
    line("un rollo del 10 negro", thw("10", "NG", "VIAKON"), 1, ROLLO),
    line("otro del 10 blanco", thw("10", "BL", "VIAKON"), 1, ROLLO),
  ]),
  msg("h016", "caja cuadrada 3/4 con tapa, 8 y 8", [
    line("caja cuadrada 3/4", /^CAJA CUADRADA GALV 3\/4/, 8, PZA),
    line("tapa", /^TAPA CUADRADA/, 8, PZA),
  ]),
  msg("h017", "6 rollos thw 10 negro viakon, si no tienes viakon condumex esta bien", [
    line("6 rollos thw 10 negro viakon", thw("10", "NG", "VIAKON"), 6, ROLLO, [], "Condumex"),
  ]),
  msg("h018", "10 contactos duplex industrial gris leviton, si no hay gris dame marfil", [
    line("10 contactos duplex industrial gris leviton", outlet("INDUSTRIAL", "GRIS", "LEVITON"), 10, PZA, [], "marfil"),
  ]),
  msg("h019", "dame 1 pinza electricista klein o truper la mas economica", [
    line("1 pinza electricista klein o truper", /PINZA ELECTRICISTA/, 1, PZA, [], "la más económica"),
  ], ["pide precio"]),
  msg("h020", "2 pastillas qo 2x60 y si no hay qo dime que manejas", [
    line("2 pastillas qo 2x60", breaker("QO", "2", 60), 2, PZA, [], "otra marca compatible"),
  ], ["pregunta por equivalente"]),
  msg("h021", "ocupo cable negro del 10", [line("cable negro del 10", thw("10", "NG"), null, null, ["marca", "cantidad"])]),
  msg("h022", "6 pastillas square d", [line("6 pastillas square d", null, 6, PZA, ["tipo", "polos", "amperes"])]),
  msg("h023", "10 tubos de 1/2", [line("10 tubos de 1/2", /TUBO .* 1\/2 IN/, 10, PZA, ["tipo"])]),
  msg("h024", "un apagador", [line("un apagador", /^APAGADOR SENCILLO/, 1, PZA, ["color", "marca"])]),
  msg("h025", "pinza de corte 1 pza", [line("pinza de corte 1 pza", /PINZA CORTE/, 1, PZA, ["marca"])]),
  msg("h026", "una luminaria para bodega", [line("una luminaria", null, 1, PZA, ["tipo", "medida"])]),
  msg("h027", "4 chalupas metalicas", [line("4 chalupas metalicas", /CHALUPA GALV/, 4, PZA, ["tipo"])]),
  msg("h028", "contactor lc1d40", [line("contactor lc1d40", contactor("TESYS-D", 40), null, null, ["bobina", "cantidad"])]),
  msg("h029", "3 cajas de tornillos autorroscantes 8x3/4", [
    line("3 cajas de tornillos autorroscantes 8x3/4", screw("8X3/4"), 3, CAJA, ["unidad"]),
  ]),
  msg("h030", "1 paquete de pijas 10x1", [line("1 paquete de pijas 10x1", woodScrew("10X1"), 1, PAQUETE, ["unidad"])]),
  msg("h031", "2 y medio rollos thw 12 azul condumex", [
    line("2 y medio rollos thw 12 azul condumex", thw("12", "AZ", "CONDUMEX"), 2.5, ROLLO),
  ]),
  msg("h032", "media docena de contactos gfci marfil leviton", [
    line("media docena de contactos gfci marfil leviton", gfci("MARFIL", "LEVITON"), 6, PZA),
  ]),
  msg("h033", "1 bolsa de taquetes 5/16", [line("1 bolsa de taquetes 5/16", anchor("5/16"), 1, PAQUETE, ["unidad"])]),
  msg("h034", ["hola buenas", "ocupo pastillas", "qo 1x20", "6"], [line("pastillas", breaker("QO", "1", 20), 6, PZA)]),
  msg("h035", ["2 rollos thw 12 negro condumex", "mejor que sean 3"], [
    line("2 rollos thw 12 negro condumex", thw("12", "NG", "CONDUMEX"), 3, ROLLO),
  ], ["corrige la cantidad"]),
  msg("h036", ["10 codos pared delgada 3/4", "y tambien 10 coples", "de la misma medida"], [
    line("10 codos pared delgada 3/4", elbow("3/4"), 10, PZA),
    line("10 coples", coupling("3/4"), 10, PZA),
  ]),
  msg("h037", ["buen dia arqui", "1 desarmador de cruz truper", "1 arco con segueta", "para llevar ahorita"], [
    line("1 desarmador de cruz truper", /DESARMADOR CRUZ .*TRUPER/, 1, PZA),
    line("1 arco con segueta", /ARCO SEGUETA/, 1, PZA),
  ], ["recoge ahora"]),
  msg("h038", "3 rollos kable 12 rrojo condumex", [
    line("3 rollos kable 12 rrojo condumex", thw("12", "RJ", "CONDUMEX"), 3, ROLLO),
  ]),
  msg("h039", "sinta aislante temflex roja 4", [line("sinta aislante temflex roja 4", /TEMFLEX ROJA/, 4, PZA)]),
  msg("h040", "ocupo dos centros de carga qod de seis espacios sobreponer y diez pastillas qo de un polo de veinte", [
    line("dos centros de carga qod de seis espacios sobreponer", loadCenter("QOD", 6, "SOBREPONER"), 2, PZA),
    line("diez pastillas qo de un polo de veinte", breaker("QO", "1", 20), 10, PZA),
  ]),
  msg("h041", "tuvo pared gruesa 3/4 5 tramos", [line("tuvo pared gruesa 3/4 5 tramos", thickWall("3/4"), 5, TRAMO)]),
  msg("h042", "2 canaletas 40x25 blancas leviton", [
    line("2 canaletas 40x25 blancas leviton", duct("40X25", "BLANCO", "LEVITON"), 2, PZA),
  ]),
  msg("h043", "maneja extensiones de uso rudo de 10 m? necesito 2", [line("extensiones de uso rudo de 10 m", null, 2, PZA)], ["pide existencia"]),
  msg("h044", "1 supresor de picos y 1 reloj timer para bomba", [
    line("1 supresor de picos", null, 1, PZA),
    line("1 reloj timer", null, 1, PZA),
  ]),
  msg("h045", "3 pastillas cutler hammer ch 1x20", [line("3 pastillas cutler hammer ch 1x20", null, 3, PZA)]),
  msg("h046", "2 rollos cable 12 amarillo thw condumex", [line("2 rollos cable 12 amarillo thw condumex", null, 2, ROLLO)]),
  msg("h047", "Estimados, favor de cotizar:\n12 tubo pvc pesado 1\"\n24 condulet LL 1/2\n6 mufas 1-1/4\nGracias, quedo pendiente.", [
    line('12 tubo pvc pesado 1"', pvc("1"), 12, PZA),
    line("24 condulet LL 1/2", fitting("CONDULET LL", 13), 24, PZA, ["tipo"]),
    line("6 mufas 1-1/4", fitting("MUFA", 32), 6, PZA, ["tipo"]),
  ], ["pide cotización"]),
  msg("h048", "mi centro de carga es siemens, dame 3 pastillas de 1x20 que le queden", [
    line("3 pastillas de 1x20", breaker("QP", "1", 20), 3, PZA),
  ], ["deben entrar en centro de carga Siemens"]),
  msg("h049", "150 m thw 2 negro viakon, 50 m thw 6 verde viakon y 1 interruptor siemens 3va 3p 150a", [
    line("150 m thw 2 negro viakon", thw("2", "NG", "VIAKON"), 150, M),
    line("50 m thw 6 verde viakon", thw("6", "VD", "VIAKON"), 50, M),
    line("1 interruptor siemens 3va 3p 150a", /CAJA MOLDEADA SENTRON 3VA 3P 150A/, 1, PZA),
  ]),
  msg("h050", "ok gracias, ya vi la cotización, mañana te confirmo si la pido", [], ["confirma mañana"]),
];
