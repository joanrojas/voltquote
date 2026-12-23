import {
  anchor,
  breaker,
  CAJA,
  CARRETE,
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
  molded,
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
  xhhw,
  type CounterMessage,
} from "./counter-suite.js";

/**
 * Invented counter messages to work on. Case c001 is the product owner's example.
 * No real customer, phone, email or tax id may appear here.
 */
export const COUNTER_MESSAGES: CounterMessage[] = [
  msg(
    "c001",
    "Buen día inge 🙌 me urge pa mañana:\n– 10 rollos cable THW cal 12 negro (condumex o kobrex)\n– 5 cajas chalupa reforzada\n– 20 contactos dúplex marfil\n– 6 tubos conduit p/delgada 3/4 con coples\n– 2 pinzas d electricista klein\n– 1 caja tornillos autorroscantes 8x1\nsi no hay cal 12 mándame cal 10 y me pasas precio porfa 🙏",
    [
      line("10 rollos cable THW cal 12 negro (condumex o kobrex)", thw("12", "NG", "CONDUMEX"), 10, ROLLO, [], "cal 10"),
      line("5 cajas chalupa reforzada", /CHALUPA GALV REFORZADA/, 5, null, ["unidad"]),
      line("20 contactos dúplex marfil", outlet("(?:COMERCIAL|INDUSTRIAL)", "MARFIL"), 20, PZA, ["grado"]),
      line("6 tubos conduit p/delgada 3/4", thinWall("3/4"), 6, PZA),
      line("coples", coupling("3/4"), null, null, ["cantidad"]),
      line("2 pinzas d electricista klein", /PINZA ELECTRICISTA .*KLEIN/, 2, PZA),
      line("1 caja tornillos autorroscantes 8x1", screw("8X1"), 1, CAJA, ["unidad"]),
    ],
    ["urgente para mañana", "pide precio"],
  ),

  // Greetings, urgency and requests around one or two products.
  msg("c002", "buenas inge, me regala precio de 3 rollos de cable thw 10 rojo condumex", [
    line("3 rollos de cable thw 10 rojo condumex", thw("10", "RJ", "CONDUMEX"), 3, ROLLO),
  ], ["pide precio"]),
  msg("c003", "Qué onda, tienes pastilla qo de 2x30? ocupo 4", [
    line("pastilla qo de 2x30", breaker("QO", "2", 30), 4, PZA),
  ], ["pide existencia"]),
  msg("c004", "oye me urge pa hoy en la tarde 2 rollos del 12 blanco viakon y 2 del 12 verde", [
    line("2 rollos del 12 blanco viakon", thw("12", "BL", "VIAKON"), 2, ROLLO),
    line("2 del 12 verde", thw("12", "VD", "VIAKON"), 2, ROLLO),
  ], ["urgente para hoy en la tarde"]),
  msg("c005", "Buenas tardes, me puede cotizar por favor 15 tramos de tubo pared delgada de 1/2 y 30 coples pared delgada 1/2. Es para obra, paso por el material mañana temprano", [
    line("15 tramos de tubo pared delgada de 1/2", thinWall("1/2"), 15, TRAMO),
    line("30 coples pared delgada 1/2", coupling("1/2"), 30, PZA),
  ], ["recoge mañana temprano"]),
  msg("c006", "jefe buenos dias, 6 chalupas y 6 apagadores sencillos blancos leviton porfa", [
    line("6 chalupas", /^CHALUPA/, 6, PZA, ["tipo"]),
    line("6 apagadores sencillos blancos leviton", toggle("SENCILLO", "BLANCO", "LEVITON"), 6, PZA),
  ]),
  msg("c007", "Hola!! todavía tienen cinta super 33? mándeme 10 por favor 🙏", [
    line("cinta super 33", /CINTA AISLAR SUPER 33/, 10, PZA),
  ], ["pide existencia"]),
  msg("c008", "inge buen dia, cuanto me sale el rollo de cable 8 negro thw iusa? serian 2", [
    line("rollo de cable 8 negro thw iusa", thw("8", "NG", "IUSA"), 2, ROLLO),
  ], ["pide precio"]),
  msg("c009", "necesito que me surtas urgente 1 centro de carga qod 8 espacios de empotrar, el cliente ya esta esperando", [
    line("1 centro de carga qod 8 espacios de empotrar", loadCenter("QOD", 8, "EMPOTRAR"), 1, PZA),
  ], ["urgente"]),
  msg("c010", "Buenas noches disculpe la hora, me aparta 5 rollos thw 14 azul condumex mañana mando por ellos gracias", [
    line("5 rollos thw 14 azul condumex", thw("14", "AZ", "CONDUMEX"), 5, ROLLO),
  ], ["apartar", "recoge mañana"]),

  // Lists with one product per row.
  msg("c011", "Material:\n4 pastillas QO 1x20\n2 pastillas QO 2x20\n1 pastilla QO 2x40\n1 centro de carga QOD 6 sobreponer", [
    line("4 pastillas QO 1x20", breaker("QO", "1", 20), 4, PZA),
    line("2 pastillas QO 2x20", breaker("QO", "2", 20), 2, PZA),
    line("1 pastilla QO 2x40", breaker("QO", "2", 40), 1, PZA),
    line("1 centro de carga QOD 6 sobreponer", loadCenter("QOD", 6, "SOBREPONER"), 1, PZA),
  ]),
  msg("c012", "100 mts poliducto naranja 1/2\n100 mts poliducto naranja 3/4\n20 chalupas pvc\n10 cajas cuadradas galv 3/4", [
    line("100 mts poliducto naranja 1/2", poly("1/2"), 100, M),
    line("100 mts poliducto naranja 3/4", poly("3/4"), 100, M),
    line("20 chalupas pvc", /CHALUPA PVC/, 20, PZA),
    line("10 cajas cuadradas galv 3/4", /^CAJA CUADRADA GALV 3\/4/, 10, PZA),
  ]),
  msg("c013", "* 2 rollos thw 12 negro viakon\n* 2 rollos thw 12 blanco viakon\n* 1 rollo thw 12 verde viakon\n* 1 cinta temflex negra", [
    line("2 rollos thw 12 negro viakon", thw("12", "NG", "VIAKON"), 2, ROLLO),
    line("2 rollos thw 12 blanco viakon", thw("12", "BL", "VIAKON"), 2, ROLLO),
    line("1 rollo thw 12 verde viakon", thw("12", "VD", "VIAKON"), 1, ROLLO),
    line("1 cinta temflex negra", /TEMFLEX NEGRA/, 1, PZA),
  ]),
  msg("c014", "lista:\n1.- 25 contactos duplex grado comercial blanco leviton\n2.- 25 placas para contacto blancas leviton\n3.- 10 contactos gfci blancos leviton", [
    line("25 contactos duplex grado comercial blanco leviton", outlet("COMERCIAL", "BLANCO", "LEVITON"), 25, PZA),
    line("25 placas para contacto blancas leviton", plate("BLANCO", "LEVITON"), 25, PZA),
    line("10 contactos gfci blancos leviton", gfci("BLANCO", "LEVITON"), 10, PZA),
  ]),
  msg("c015", "6 tubo pared gruesa 1\"\n6 tubo pared gruesa 2\"\n12 condulet LB de 1\"", [
    line('6 tubo pared gruesa 1"', thickWall("1"), 6, PZA),
    line('6 tubo pared gruesa 2"', thickWall("2"), 6, PZA),
    line('12 condulet LB de 1"', fitting("CONDULET LB", 25), 12, PZA, ["tipo"]),
  ]),
  msg("c016", "✅ 1 pinza de corte klein\n✅ 1 pinza de punta klein\n✅ 1 desarmador plano 1/4 klein\n✅ 1 desarmador de cruz klein", [
    line("1 pinza de corte klein", /PINZA CORTE .*KLEIN/, 1, PZA),
    line("1 pinza de punta klein", /PINZA PUNTA .*KLEIN/, 1, PZA),
    line("1 desarmador plano 1/4 klein", /DESARMADOR PLANO .*KLEIN/, 1, PZA),
    line("1 desarmador de cruz klein", /DESARMADOR CRUZ .*KLEIN/, 1, PZA),
  ]),
  msg("c017", "pa la obra de la escuela:\n30 luminarias led t8 18w\n8 reflectores led 50w\n4 high bay 100w", [
    line("30 luminarias led t8 18w", lamp("LED-T8", 18), 30, PZA),
    line("8 reflectores led 50w", lamp("LED-REF", 50), 8, PZA),
    line("4 high bay 100w", null, 4, PZA),
  ]),
  msg("c018", "12 fusibles FRS-R 30\n6 fusibles FRS-R 60\n3 fusibles LPJ 100", [
    line("12 fusibles FRS-R 30", fuse("FRS-R", 30), 12, PZA),
    line("6 fusibles FRS-R 60", fuse("FRS-R", 60), 6, PZA),
    line("3 fusibles LPJ 100", fuse("LPJ", 100), 3, PZA),
  ]),
  msg("c019", "2 contactor lc1d18 bobina 220\n1 contactor lc1d32 bobina 127\n1 contactor lc1d9 24v", [
    line("2 contactor lc1d18 bobina 220", contactor("TESYS-D", 18, "220"), 2, PZA),
    line("1 contactor lc1d32 bobina 127", contactor("TESYS-D", 32, "127"), 1, PZA),
    line("1 contactor lc1d9 24v", contactor("TESYS-D", 9, "24"), 1, PZA),
  ]),
  msg("c020", "300 m thw 6 negro condumex\n100 m thw 6 verde condumex\n1 carrete 1/0 negro condumex", [
    line("300 m thw 6 negro condumex", thw("6", "NG", "CONDUMEX"), 300, M),
    line("100 m thw 6 verde condumex", thw("6", "VD", "CONDUMEX"), 100, M),
    line("1 carrete 1/0 negro condumex", thw("1/0", "NG", "CONDUMEX"), 1, CARRETE),
  ]),

  // Two or more products in one sentence.
  msg("c021", "mandame 6 tubos pared delgada 3/4 con 6 coples y 4 codos de los mismos", [
    line("6 tubos pared delgada 3/4", thinWall("3/4"), 6, PZA),
    line("6 coples", coupling("3/4"), 6, PZA),
    line("4 codos", elbow("3/4"), 4, PZA),
  ]),
  msg("c022", "10 contactos con su placa, duplex comercial marfil leviton", [
    line("10 contactos", outlet("COMERCIAL", "MARFIL", "LEVITON"), 10, PZA),
    line("placa", plate("MARFIL", "LEVITON"), 10, PZA),
  ]),
  msg("c023", "me das 20 chalupas galv reforzadas mas 20 apagadores sencillos blancos leviton y 1 cinta temflex negra", [
    line("20 chalupas galv reforzadas", /CHALUPA GALV REFORZADA/, 20, PZA),
    line("20 apagadores sencillos blancos leviton", toggle("SENCILLO", "BLANCO", "LEVITON"), 20, PZA),
    line("1 cinta temflex negra", /TEMFLEX NEGRA/, 1, PZA),
  ]),
  msg("c024", "ocupo 1 rollo negro, 1 blanco y 1 verde del 12 thw condumex", [
    line("1 rollo negro", thw("12", "NG", "CONDUMEX"), 1, ROLLO),
    line("1 blanco", thw("12", "BL", "CONDUMEX"), 1, ROLLO),
    line("1 verde", thw("12", "VD", "CONDUMEX"), 1, ROLLO),
  ]),
  msg("c025", "un centro de carga qod de 4 empotrar con 4 pastillas qo de 1x15", [
    line("un centro de carga qod de 4 empotrar", loadCenter("QOD", 4, "EMPOTRAR"), 1, PZA),
    line("4 pastillas qo de 1x15", breaker("QO", "1", 15), 4, PZA),
  ]),
  msg("c026", "taquetes de 1/4 con su pija 8x1, unos 50 de cada uno", [
    line("taquetes de 1/4", anchor("1/4"), 50, PZA),
    line("pija 8x1", woodScrew("8X1"), 50, PZA),
  ]),
  msg("c027", "8 tramos conduit pared delgada 1/2, conectores y coples pa los 8", [
    line("8 tramos conduit pared delgada 1/2", thinWall("1/2"), 8, TRAMO),
    line("conectores", connector("1/2"), null, null, ["cantidad"]),
    line("coples", coupling("1/2"), null, null, ["cantidad"]),
  ]),
  msg("c028", "2 pinzas de electricista truper y un flexometro de 5m", [
    line("2 pinzas de electricista truper", /PINZA ELECTRICISTA .*TRUPER/, 2, PZA),
    line("un flexometro de 5m", /FLEXOMETRO 5M/, 1, PZA),
  ]),
  msg("c029", "caja octagonal 1/2 con tapa 15 juegos", [
    line("caja octagonal 1/2", /^CAJA OCTAGONAL GALV 1\/2/, 15, null),
    line("tapa", /TAPA OCTAGONAL/, 15, null),
  ]),
  msg("c030", "50 m de cable 10 negro y 50 del 10 blanco thw viakon, tambien 10 zapatas", [
    line("50 m de cable 10 negro", thw("10", "NG", "VIAKON"), 50, M),
    line("50 del 10 blanco thw viakon", thw("10", "BL", "VIAKON"), 50, M),
    line("10 zapatas", null, 10, PZA),
  ]),

  // Alternatives and brand options.
  msg("c031", "4 rollos thw 12 rojo condumex, si no hay condumex mandame viakon", [
    line("4 rollos thw 12 rojo condumex", thw("12", "RJ", "CONDUMEX"), 4, ROLLO, [], "Viakon"),
  ]),
  msg("c032", "3 pastillas qo 1p 30a\nsi no tienes square d dime que otra me sirve", [
    line("3 pastillas qo 1p 30a", breaker("QO", "1", 30), 3, PZA, [], "otra marca compatible"),
  ], ["pregunta por equivalente"]),
  msg("c033", "10 apagadores sencillos marfil leviton o legrand, lo que tengas", [
    line("10 apagadores sencillos marfil leviton o legrand", toggle("SENCILLO", "MARFIL", "LE(?:VITON|GRAND)"), 10, PZA, [], "Legrand"),
  ]),
  msg("c034", "necesito 2 rollos cal 10 thw negro iusa, si esta muy caro mejor cal 12", [
    line("2 rollos cal 10 thw negro iusa", thw("10", "NG", "IUSA"), 2, ROLLO, [], "cal 12"),
  ], ["pide precio"]),
  msg("c035", "cinta super 33 5 pzas, y si no hay la temflex negra", [
    line("cinta super 33 5 pzas", /CINTA AISLAR SUPER 33/, 5, PZA, [], "Temflex negra"),
  ]),
  msg("c036", "20 tramos pared delgada de 3/4, si no hay completos los que tengas", [
    line("20 tramos pared delgada de 3/4", thinWall("3/4"), 20, TRAMO, [], "entrega parcial"),
  ]),
  msg("c037", "1 reflector led 50w o de 40w lo que sea mas barato", [
    line("1 reflector led 50w", lamp("LED-REF", 50), 1, PZA, [], "40W"),
  ], ["pide precio"]),
  msg("c038", "2 pinzas de corte klein, si no truper", [
    line("2 pinzas de corte klein", /PINZA CORTE .*KLEIN/, 2, PZA, [], "Truper"),
  ]),
  msg("c039", "Ocupo 6 rollos cable 12 negro marca kobrex o condumex", [
    line("6 rollos cable 12 negro marca kobrex o condumex", thw("12", "NG", "CONDUMEX"), 6, ROLLO, [], "Kobrex"),
  ]),
  msg("c040", "8 contactos duplex comercial blanco leviton, a falta de blanco marfil", [
    line("8 contactos duplex comercial blanco leviton", outlet("COMERCIAL", "BLANCO", "LEVITON"), 8, PZA, [], "marfil"),
  ]),

  // Missing data: the right answer is a question.
  msg("c041", "Hola necesito cable", [line("cable", null, null, null, ["calibre", "color", "marca", "cantidad"])]),
  msg("c042", "me cotizas 5 rollos de cable del 12", [
    line("5 rollos de cable del 12", thw("12"), 5, ROLLO, ["color", "marca"]),
  ], ["pide precio"]),
  msg("c043", "10 pastillas de 20 amp", [line("10 pastillas de 20 amp", null, 10, PZA, ["marca", "polos"])]),
  msg("c044", "un centro de carga pa casa", [
    line("un centro de carga", null, 1, PZA, ["marca", "medida", "montaje"]),
  ]),
  msg("c045", "tubo conduit de 3/4 15 tramos", [
    line("tubo conduit de 3/4 15 tramos", /TUBO CONDUIT PARED (?:DELGADA|GRUESA) 3\/4 IN/, 15, TRAMO, ["tipo"]),
  ]),
  msg("c046", "cinta de aislar 3", [line("cinta de aislar 3", /^CINTA AISLAR/, 3, PZA, ["tipo"])]),
  msg("c047", "1 contactor de 25 amp", [line("1 contactor de 25 amp", null, 1, PZA, ["marca", "bobina"])]),
  msg("c048", "contactos blancos 12 pzas", [
    line("contactos blancos 12 pzas", outlet("(?:COMERCIAL|INDUSTRIAL)", "BLANCO"), 12, PZA, ["marca", "grado"]),
  ]),
  msg("c049", "50 tornillos", [line("50 tornillos", /^TORNILLO/, 50, PZA, ["medida"])]),
  msg("c050", "fusibles de 30 amperes 6", [line("fusibles de 30 amperes 6", null, 6, PZA, ["tipo"])]),
  msg("c051", "pastilla qo 40", [line("pastilla qo 40", breaker("QO", "[123]", 40), null, null, ["polos", "cantidad"])]),
  msg("c052", "coples pared delgada 20", [line("coples pared delgada 20", /^COPLE PARED DELGADA/, 20, PZA, ["medida"])]),
  msg("c053", "me das precio de la caja de cable 12 blanco condumex", [
    line("caja de cable 12 blanco condumex", thw("12", "BL", "CONDUMEX"), null, null, ["cantidad", "unidad"]),
  ], ["pide precio"]),
  msg("c054", "ocupo unas pinzas", [line("unas pinzas", null, null, null, ["tipo", "marca", "cantidad"])]),
  msg("c055", "un gabinete para intemperie", [line("un gabinete", null, 1, PZA, ["medida", "tipo"])]),

  // Boxes, packages and other units.
  msg("c056", "2 cajas de pijas 8x1/2 y 1 caja de taquetes 1/4", [
    line("2 cajas de pijas 8x1/2", woodScrew("8X1/2"), 2, CAJA, ["unidad"]),
    line("1 caja de taquetes 1/4", anchor("1/4"), 1, CAJA, ["unidad"]),
  ]),
  msg("c057", "un paquete de cinta temflex negra", [line("un paquete de cinta temflex negra", /TEMFLEX NEGRA/, 1, PAQUETE, ["unidad"])]),
  msg("c058", "medio rollo thw 8 verde condumex", [
    line("medio rollo thw 8 verde condumex", thw("8", "VD", "CONDUMEX"), 0.5, ROLLO),
  ]),
  msg("c059", "rollo y medio del 10 negro thw condumex", [
    line("rollo y medio del 10 negro thw condumex", thw("10", "NG", "CONDUMEX"), 1.5, ROLLO),
  ]),
  msg("c060", "una docena de apagadores sencillos blancos leviton", [
    line("una docena de apagadores sencillos blancos leviton", toggle("SENCILLO", "BLANCO", "LEVITON"), 12, PZA),
  ]),
  msg("c061", "1 ciento de tornillo autorroscante 10x1", [line("1 ciento de tornillo autorroscante 10x1", screw("10X1"), 100, PZA)]),
  msg("c062", "2 rollos poliducto naranja 3/4", [line("2 rollos poliducto naranja 3/4", poly("3/4"), 2, null, ["unidad"])]),
  msg("c063", "1 caja de pastillas qo 1x20", [line("1 caja de pastillas qo 1x20", breaker("QO", "1", 20), 1, CAJA, ["unidad"])]),
  msg("c064", "25 mts de cada color negro rojo y blanco cal 10 thw viakon", [
    line("negro", thw("10", "NG", "VIAKON"), 25, M),
    line("rojo", thw("10", "RJ", "VIAKON"), 25, M),
    line("blanco cal 10 thw viakon", thw("10", "BL", "VIAKON"), 25, M),
  ]),
  msg("c065", "1,200 metros thw 12 negro condumex", [
    line("1,200 metros thw 12 negro condumex", thw("12", "NG", "CONDUMEX"), 1200, M),
  ]),

  // Orders sent in pieces, and buyers who change their mind.
  msg("c066", ["buenas", "3 rollos del 12", "negro thw", "condumex porfa"], [
    line("3 rollos del 12", thw("12", "NG", "CONDUMEX"), 3, ROLLO),
  ]),
  msg("c067", ["10 pastillas qo 1x15", "perdon", "que sean 8"], [
    line("10 pastillas qo 1x15", breaker("QO", "1", 15), 8, PZA),
  ], ["corrige la cantidad"]),
  msg("c068", ["inge ocupo contactos", "15", "duplex comercial marfil leviton"], [
    line("contactos", outlet("COMERCIAL", "MARFIL", "LEVITON"), 15, PZA),
  ]),
  msg("c069", ["2 rollos thw 14 rojo iusa", "agregale 1 cinta super 33", "y 10 chalupas galv reforzadas"], [
    line("2 rollos thw 14 rojo iusa", thw("14", "RJ", "IUSA"), 2, ROLLO),
    line("1 cinta super 33", /CINTA AISLAR SUPER 33/, 1, PZA),
    line("10 chalupas galv reforzadas", /CHALUPA GALV REFORZADA/, 10, PZA),
  ]),
  msg("c070", ["4 codos pared delgada 1/2", "4 codos pared delgada 3/4", "los de 1/2 ya no, cancelalos"], [
    line("4 codos pared delgada 3/4", elbow("3/4"), 4, PZA),
  ], ["cancela los codos de 1/2"]),
  msg("c071", ["buen dia", "me pasas precio del qo 2x50", "son 2", "y tiempo de entrega"], [
    line("qo 2x50", breaker("QO", "2", 50), 2, PZA),
  ], ["pide precio", "pide tiempo de entrega"]),
  msg("c072", ["1 centro de carga qod", "de 12", "de sobreponer"], [
    line("1 centro de carga qod", loadCenter("QOD", 12, "SOBREPONER"), 1, PZA),
  ]),
  msg("c073", ["20 m thw 4 negro condumex", "hola?", "sigues ahi?", "me urge"], [
    line("20 m thw 4 negro condumex", thw("4", "NG", "CONDUMEX"), 20, M),
  ], ["urgente"]),

  // Typing slips, shorthand and voice-style text.
  msg("c074", "2 royos cable tw 12 negro condumx", [
    line("2 royos cable tw 12 negro condumx", thw("12", "NG", "CONDUMEX"), 2, ROLLO, ["tipo"]),
  ]),
  msg("c075", "5 pastiyas qo d 1x20", [line("5 pastiyas qo d 1x20", breaker("QO", "1", 20), 5, PZA)]),
  msg("c076", "8 chalupas galbanizadas reforsadas", [line("8 chalupas galbanizadas reforsadas", /CHALUPA GALV REFORZADA/, 8, PZA)]),
  msg("c077", "3 apagador d escalera blanco leviton", [
    line("3 apagador d escalera blanco leviton", toggle("3 VIAS", "BLANCO", "LEVITON"), 3, PZA),
  ]),
  msg("c078", "pues mira ocupo como unos veinte contactos duplex comerciales marfil leviton y unas diez placas marfil leviton", [
    line("veinte contactos duplex comerciales marfil leviton", outlet("COMERCIAL", "MARFIL", "LEVITON"), 20, PZA),
    line("diez placas marfil leviton", plate("MARFIL", "LEVITON"), 10, PZA),
  ]),
  msg("c079", "tubo pd 3/4 10 pzs conectores pd 3/4 20 pzs", [
    line("tubo pd 3/4 10 pzs", thinWall("3/4"), 10, PZA),
    line("conectores pd 3/4 20 pzs", connector("3/4"), 20, PZA),
  ]),
  msg("c080", "OCUPO 3 INTERRUPTORES QO 3X60 URGE", [
    line("3 INTERRUPTORES QO 3X60", breaker("QO", "3", 60), 3, PZA),
  ], ["urgente"]),
  msg("c081", "4 kontactos de falla a tierra blancos leviton", [
    line("4 kontactos de falla a tierra blancos leviton", gfci("BLANCO", "LEVITON"), 4, PZA),
  ]),
  msg("c082", "2 rollos vinanel 10 negro", [line("2 rollos vinanel 10 negro", thw("10", "NG", "CONDUMEX"), 2, ROLLO)]),
  msg("c083", "canaleta 25x16 blanca legrand 12 tramos", [
    line("canaleta 25x16 blanca legrand 12 tramos", duct("25X16", "BLANCO", "LEGRAND"), 12, TRAMO),
  ]),

  // Products the demo catalog does not carry.
  msg("c084", "tienes timbres inalambricos? ocupo 2", [line("timbres inalambricos", null, 2, PZA)], ["pide existencia"]),
  msg("c085", "10 focos led 9w luz blanca", [line("10 focos led 9w luz blanca", null, 10, PZA)]),
  msg("c086", "1 transformador seco 15 kva 440 a 220", [line("1 transformador seco 15 kva 440 a 220", null, 1, PZA)]),
  msg("c087", "3 clavijas y 3 pastillas qo 1x20", [
    line("3 clavijas", null, 3, PZA),
    line("3 pastillas qo 1x20", breaker("QO", "1", 20), 3, PZA),
  ]),
  msg("c088", "5 pastillas homeline 1x20", [line("5 pastillas homeline 1x20", null, 5, PZA)]),
  msg("c089", "50 m cable uso rudo 3x12", [line("50 m cable uso rudo 3x12", null, 50, M)]),
  msg("c090", "2 pastillas ge thql 2x30", [line("2 pastillas ge thql 2x30", null, 2, PZA)]),
  msg("c091", "varilla de tierra con conector 1 pza y 10 m de cable desnudo cal 4", [
    line("varilla de tierra", null, 1, PZA),
    line("conector", null, 1, PZA),
    line("10 m de cable desnudo cal 4", null, 10, M),
  ]),

  // Bigger and more technical orders.
  msg("c092", "Buen día, solicito cotización:\n2 interruptores powerpact 3 polos 100 amperes\n1 interruptor powerpact 3 polos 225 amperes\n200 m cable xhhw-2 cal 2 negro condumex\nFavor de incluir tiempo de entrega.", [
    line("2 interruptores powerpact 3 polos 100 amperes", molded("POWERPACT", 100), 2, PZA),
    line("1 interruptor powerpact 3 polos 225 amperes", molded("POWERPACT", 225), 1, PZA),
    line("200 m cable xhhw-2 cal 2 negro condumex", xhhw("2", "NG", "CONDUMEX"), 200, M),
  ], ["pide cotización", "pide tiempo de entrega"]),
  msg("c093", "Para tablero:\n3 pastillas siemens QP 1x20\n1 pastilla siemens QP 2x40\n1 centro de carga siemens 8 espacios empotrar", [
    line("3 pastillas siemens QP 1x20", breaker("QP", "1", 20), 3, PZA),
    line("1 pastilla siemens QP 2x40", breaker("QP", "2", 40), 1, PZA),
    line("1 centro de carga siemens 8 espacios empotrar", loadCenter("LOW", 8, "EMPOTRAR"), 1, PZA),
  ]),
  msg("c094", "6 termomagneticos abb riel din 1 polo 20 amp y 2 de 2 polos 32 amp", [
    line("6 termomagneticos abb riel din 1 polo 20 amp", breaker("SH200", "1", 20), 6, PZA),
    line("2 de 2 polos 32 amp", null, 2, PZA),
  ]),
  msg("c095", "arranque de bomba: contactor schneider 25a bobina 220 y 3 fusibles trs-r 40", [
    line("contactor schneider 25a bobina 220", contactor("TESYS-D", 25, "220"), null, null, ["cantidad"]),
    line("3 fusibles trs-r 40", fuse("TRS-R", 40), 3, PZA),
  ]),
  msg("c096", "15 tubos pvc pesado 1 1/2 y 6 tubos pvc pesado 2", [
    line("15 tubos pvc pesado 1 1/2", pvc("1-1/2"), 15, PZA),
    line("6 tubos pvc pesado 2", pvc("2"), 6, PZA),
  ]),
  msg("c097", "4 pastillas eaton br 1x20 y 1 br 2x30", [
    line("4 pastillas eaton br 1x20", breaker("BR", "1", 20), 4, PZA),
    line("1 br 2x30", breaker("BR", "2", 30), 1, PZA),
  ]),
  msg("c098", "30 abrazaderas omega 3/4, 30 pijas 8x1 y 30 taquetes 1/4", [
    line("30 abrazaderas omega 3/4", fitting("ABRAZADERA OMEGA", 19), 30, PZA, ["tipo"]),
    line("30 pijas 8x1", woodScrew("8X1"), 30, PZA),
    line("30 taquetes 1/4", anchor("1/4"), 30, PZA),
  ]),
  msg("c099", "tengo un tablero qo y necesito 2 pastillas de 1x20, me sirven siemens?", [
    line("2 pastillas de 1x20", breaker("QO", "1", 20), 2, PZA),
  ], ["pregunta si puede usar Siemens en tablero QO"]),

  // No order at all.
  msg("c100", "Buenos días inge, ya quedó lista mi cotización? me la manda en pdf y con factura por favor", [], ["pide PDF", "pide factura"]),
];
