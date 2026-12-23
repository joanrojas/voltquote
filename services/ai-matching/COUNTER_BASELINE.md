# Counter language: first score

150 invented messages in the style of the product owner's example: 100 to work on
(`src/counter-messages.ts`) and 50 held back (`src/counter-messages-held.ts`). Taken on 2026-12-23 with the
extraction and matching rules of main `22fa50a`. `npm run eval` fails when a later change scores worse than
`COUNTER_BASELINE` in `src/counter-eval.ts`.

A counter seller has not checked the expected answers yet.

```text
Counter language          to work on      held back
===================================================
Messages all right:       34/100 (34%)    16/50 (32%)
Lines found:              79/167 (47%)    40/81 (49%)
Lines wrong:              28/167 (17%)    11/81 (14%)
Lines missed:             60/167 (36%)    30/81 (37%)
False lines:              20              8
Correctly doubtful:       16/31 (52%)     8/15 (53%)
Needless doubt:           20/136 (15%)    11/66 (17%)
Wrong greens:             4               1
```

- **Found:** right product, quantity and unit. For something the demo catalog does not carry, no product offered.
- **Wrong:** another product, quantity or unit.
- **Missed:** no line, or no product although the catalog carries it.
- **Correctly doubtful:** the line needs a question, it was found, and it is not GREEN.
- **Needless doubt:** the line was found and could be quoted as written, but it is not GREEN.
- **Wrong greens:** GREEN on a line that is wrong, that nobody asked for, or that still needs a question.

Notes ("urgente para mañana") and alternatives ("si no hay cal 12, cal 10") are in the expected answers but are not
scored: the reader has no place for them yet. Orders sent in pieces are read as one text.

Do not write rules or prompts from the held-back messages. The scorecard prints only their totals.

## Failures in the messages to work on

Run `npm run eval:counter -w @voltquote/ai-matching` for the current list.

| Message | Result | Asked | Read |
| --- | --- | --- | --- |
| c001 | missed | 6 tubos conduit p/delgada 3/4 | 6 PZA no product (RED) |
| c001 | missed | coples | no line |
| c001 | false line | Buen día inge 🙌 me urge pa mañana | ? ? no product (RED) |
| c001 | false line | si no hay cal 12 mándame cal 10 y me pasas precio porfa 🙏 | ? RLL100 CAB CU THW-LS CAL 12 AZ R/100M CONDUMEX 600V (YELLOW) |
| c002 | missed | 3 rollos de cable thw 10 rojo condumex | ? RLL100 no product (RED) |
| c003 | wrong | pastilla qo de 2x30 | ? PZA INT TERM QO 2P 30A SQD (YELLOW) |
| c004 | wrong | 2 del 12 verde | 2 PZA CAB CU THW-LS CAL 12 VD XM IUSA 600V (RED) |
| c006 | missed | 6 chalupas | 6 PZA no product (RED) |
| c006 | wrong | 6 apagadores sencillos blancos leviton | 6 PZA APAGADOR SENCILLO 15A MARFIL LEVITON (YELLOW) |
| c007 | missed | cinta super 33 | ? ? no product (RED) |
| c008 | wrong | rollo de cable 8 negro thw iusa | ? RLL100 CAB CU THW-LS CAL 8 NG R/100M IUSA 600V (YELLOW) |
| c010 | missed | 5 rollos thw 14 azul condumex | 5 RLL100 no product (RED) |
| c013 | missed | 2 rollos thw 12 negro viakon | 2 RLL100 no product (RED) |
| c013 | missed | 2 rollos thw 12 blanco viakon | 2 RLL100 no product (RED) |
| c013 | missed | 1 rollo thw 12 verde viakon | 1 RLL100 no product (RED) |
| c014 | wrong | 25 placas para contacto blancas leviton | ? PZA PLACA NYLON CONTACTO DUPLEX MARFIL LEVITON (YELLOW) |
| c014 | wrong | 10 contactos gfci blancos leviton | 10 PZA CONTACTO GFCI 20A FALLA TIERRA GRIS LEVITON (YELLOW) |
| c015 | wrong | 12 condulet LB de 1" | 12 PZA CONDULET LB 38MM INOX ESTANDAR (YELLOW) |
| c017 | false line | pa la obra de la escuela | ? ? no product (RED) |
| c018 | missed | 12 fusibles FRS-R 30 | 12 PZA no product (RED) |
| c018 | missed | 6 fusibles FRS-R 60 | 6 PZA no product (RED) |
| c018 | missed | 3 fusibles LPJ 100 | 3 PZA no product (RED) |
| c019 | missed | 2 contactor lc1d18 bobina 220 | 2 PZA no product (RED) |
| c019 | missed | 1 contactor lc1d32 bobina 127 | 1 PZA no product (RED) |
| c019 | missed | 1 contactor lc1d9 24v | 1 PZA no product (RED) |
| c020 | missed | 300 m thw 6 negro condumex | 300 M no product (RED) |
| c020 | missed | 100 m thw 6 verde condumex | 100 M no product (RED) |
| c020 | missed | 1 carrete 1/0 negro condumex | 1 CAR1000 no product (RED) |
| c021 | missed | 6 tubos pared delgada 3/4 | 6 PZA no product (RED) |
| c021 | missed | 6 coples | no line |
| c021 | missed | 4 codos | 4 PZA no product (RED) |
| c022 | missed | placa | no line |
| c023 | missed | 20 chalupas galv reforzadas | 20 PZA no product (RED) |
| c023 | missed | 20 apagadores sencillos blancos leviton | no line |
| c024 | missed | 1 blanco | no line |
| c024 | missed | 1 verde | no line |
| c025 | missed | un centro de carga qod de 4 empotrar | 1 PZA no product (RED) |
| c025 | missed | 4 pastillas qo de 1x15 | no line |
| c026 | wrong | taquetes de 1/4 | ? ? TAQUETE PLASTICO 1/4 (YELLOW) |
| c026 | missed | pija 8x1 | no line |
| c027 | missed | conectores | ? PZA no product (RED) |
| c027 | missed | coples | no line |
| c028 | missed | un flexometro de 5m | no line |
| c029 | wrong | caja octagonal 1/2 | ? ? CAJA OCTAGONAL GALV 3/4 (YELLOW) |
| c029 | missed | tapa | no line |
| c030 | wrong | 50 m de cable 10 negro | 50 M CAB CU THW-LS CAL 10 NG XM IUSA 600V (YELLOW) |
| c030 | missed | 50 del 10 blanco thw viakon | 50 PZA no product (RED) |
| c030 | missed | 10 zapatas | no line |
| c031 | missed | 4 rollos thw 12 rojo condumex | 4 RLL100 no product (RED) |
| c032 | false line | si no tienes square d dime que otra me sirve | ? ? no product (RED) |
| c037 | missed | 1 reflector led 50w | 1 PZA no product (RED) |
| c038 | wrong | 2 pinzas de corte klein | 2 PZA PINZA CORTE DIAGONAL 7IN TRUPER (YELLOW) |
| c042 | wrong | 5 rollos de cable del 12 | 5 RLL100 CAB CU XHHW-2 CAL 12 RJ R/100M VIAKON 600V (YELLOW) |
| c045 | WRONG GREEN | tubo conduit de 3/4 15 tramos | 15 TRM3M TUBO CONDUIT PARED DELGADA 3/4 IN (GREEN) |
| c046 | wrong | cinta de aislar 3 | ? ? CINTA AISLAR TEMFLEX VERDE 3M (YELLOW) |
| c048 | wrong | contactos blancos 12 pzas | 12 PZA CONTACTO GFCI 20A FALLA TIERRA BLANCO LEVITON (YELLOW) |
| c049 | missed | 50 tornillos | 50 PZA no product (RED) |
| c050 | wrong | fusibles de 30 amperes 6 | ? PZA no product (RED) |
| c052 | wrong | coples pared delgada 20 | ? PZA COPLE PARED DELGADA 2 IN (YELLOW) |
| c058 | missed | medio rollo thw 8 verde condumex | 0.5 RLL100 no product (RED) |
| c060 | wrong | una docena de apagadores sencillos blancos leviton | ? PZA APAGADOR SENCILLO 15A MARFIL LEVITON (YELLOW) |
| c061 | missed | 1 ciento de tornillo autorroscante 10x1 | 1 PZA no product (RED) |
| c064 | missed | rojo | no line |
| c064 | missed | blanco cal 10 thw viakon | no line |
| c065 | missed | 1,200 metros thw 12 negro condumex | 1200 M no product (RED) |
| c066 | wrong | 3 rollos del 12 | 3 RLL100 CAB CU XHHW-2 CAL 12 RJ R/100M VIAKON 600V (YELLOW) |
| c066 | false line | negro thw | ? RLL100 no product (RED) |
| c066 | false line | condumex porfa | ? ? CAB CU THW-LS CAL 12 AZ R/100M CONDUMEX 600V (RED) |
| c067 | WRONG GREEN | 10 pastillas qo 1x15 | 10 PZA INT TERM QO 1P 15A SQD (GREEN) |
| c067 | false line | perdon | ? ? no product (RED) |
| c067 | false line | que sean 8 | ? ? no product (RED) |
| c068 | missed | contactos | ? PZA no product (RED) |
| c068 | false line | 15 | 15 PZA no product (RED) |
| c068 | false line | duplex comercial marfil leviton | ? ? CONTACTO DUPLEX POLARIZADO GRADO COMERCIAL MARFIL LEVITON (YELLOW) |
| c069 | missed | 2 rollos thw 14 rojo iusa | 2 RLL100 no product (RED) |
| c069 | missed | 1 cinta super 33 | ? ? no product (RED) |
| c069 | wrong | 10 chalupas galv reforzadas | 10 PZA CHALUPA GALV ESTANDAR (YELLOW) |
| c070 | WRONG GREEN (false line) | 4 codos pared delgada 1/2 | 4 PZA CODO PARED DELGADA 1/2 IN (GREEN) |
| c070 | false line | los de 1/2 ya no, cancelalos | ? ? no product (RED) |
| c071 | wrong | qo 2x50 | ? PZA INT TERM QO 2P 50A SQD (YELLOW) |
| c071 | false line | son 2 | 2 PZA no product (RED) |
| c072 | missed | 1 centro de carga qod | 1 PZA no product (RED) |
| c072 | false line | de 12 | ? ? no product (RED) |
| c072 | false line | de sobreponer | ? ? CENTRO CARGA IUSA 4P SOBREPONER IUSA (YELLOW) |
| c073 | missed | 20 m thw 4 negro condumex | 20 M no product (RED) |
| c073 | false line | sigues ahi? | ? ? no product (RED) |
| c074 | missed | 2 royos cable tw 12 negro condumx | 2 PZA no product (RED) |
| c075 | missed | 5 pastiyas qo d 1x20 | 5 PZA no product (RED) |
| c076 | missed | 8 chalupas galbanizadas reforsadas | 8 PZA no product (RED) |
| c077 | WRONG GREEN | 3 apagador d escalera blanco leviton | 3 PZA APAGADOR SENCILLO 15A BLANCO LEVITON (GREEN) |
| c078 | wrong | veinte contactos duplex comerciales marfil leviton | 20 PZA CONTACTO DUPLEX POLARIZADO GRADO INDUSTRIAL MARFIL LEVITON (YELLOW) |
| c078 | missed | diez placas marfil leviton | no line |
| c079 | wrong | tubo pd 3/4 10 pzs | 10 PZA TUBO CONDUIT PARED GRUESA 3/4 IN (RED) |
| c079 | missed | conectores pd 3/4 20 pzs | no line |
| c081 | missed | 4 kontactos de falla a tierra blancos leviton | 4 PZA no product (RED) |
| c082 | missed | 2 rollos vinanel 10 negro | 2 RLL100 no product (RED) |
| c084 | wrong | timbres inalambricos | ? ? no product (RED) |
| c091 | missed | conector | no line |
| c091 | wrong | 10 m de cable desnudo cal 4 | 10 M CAB CU THW-LS CAL 4 BL XM CONDUMEX 600V (YELLOW) |
| c092 | wrong | 200 m cable xhhw-2 cal 2 negro condumex | 200 M CAB CU THW-LS CAL 2 NG XM CONDUMEX 600V (YELLOW) |
| c092 | false line | Buen día, solicito cotización | ? ? no product (RED) |
| c092 | false line | Favor de incluir tiempo de entrega | ? ? no product (RED) |
| c093 | false line | Para tablero | ? PZA no product (RED) |
| c094 | missed | 6 termomagneticos abb riel din 1 polo 20 amp | 6 PZA no product (RED) |
| c095 | missed | contactor schneider 25a bobina 220 | ? PZA no product (RED) |
| c095 | missed | 3 fusibles trs-r 40 | 3 PZA no product (RED) |
| c098 | wrong | 30 abrazaderas omega 3/4 | 30 PZA ABRAZADERA OMEGA 32MM ALUM LIGERO (YELLOW) |
| c099 | missed | 2 pastillas de 1x20 | 1 PZA no product (RED) |
| c100 | false line | ya quedó lista mi cotización? me la manda en pdf y con factura por favor | ? ? no product (RED) |
