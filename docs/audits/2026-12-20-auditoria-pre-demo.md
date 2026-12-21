# Auditoría pre-demo de VoltQuote MX — hallazgos completos y recomendación

| | |
| --- | --- |
| **Fecha** | 2026-12-20 |
| **Código auditado** | `origin/main` @ `4767b80` (incluye PR #13, #14, #15 y #17) |
| **Despliegue auditado** | `https://voltquote-hazel.vercel.app` (Vercel Hobby + Supabase Postgres) |
| **Tipo** | Solo lectura. No se editó código, no se hizo commit, no se corrió build, tests ni seeds. |
| **Fuera de alcance** | Lo que resuelven PR #12 (`SENT`/`LOST`, `/perdidas`) y PR #16 (webhooks firmados de email y WhatsApp). Ambos siguen abiertos con la etiqueta `changes-requested`. |
| **Estado de este archivo** | Registro histórico con fecha. Refleja `4767b80`; varios hallazgos se corrigieron después. Verificar contra `main` antes de actuar. |

## Cómo leer este documento

Cada hallazgo lleva una etiqueta de evidencia:

| Etiqueta | Significado |
| --- | --- |
| `[VIVO]` | Comprobado contra el despliegue real con una petición de solo lectura. |
| `[V]` | Leído y confirmado directamente en el código de `origin/main` durante la verificación final. |
| `[L]` | Leído en el código durante el barrido de exploración, con ruta y línea, sin segunda verificación independiente. |
| `[D]` | Deducido del código sin ejecutarlo (por ejemplo, el resultado de una regex ante una frase). Hay que confirmarlo con un test antes de corregir. |
| `[?]` | No verificable desde el repositorio (configuración de Vercel o Supabase). |

Prioridades: `P0` bloquea la demo, `P1` alto impacto, `P2` pulido. Esfuerzo: `S` menos de 2 h, `M` de 2 a 4 h, `L` más de 4 h.

Las líneas de `src/lib/quote-service.ts`, `packages/sandbox/**` y `services/ai-matching/**` se refieren a la versión de `origin/main`, que difiere de la copia de trabajo actual.

---

## 1. Resumen ejecutivo

VoltQuote **no se puede demostrar hoy en la URL de Vercel**. Toda la API responde 401 y no existe pantalla de entrada. Comprobado en vivo el 2026-12-20: `GET /api/session` devuelve `401 {"error":"unauthorized","reason":"missing_header"}`, mientras `GET /` devuelve 200. Este es el mayor riesgo único.

Ese muro explica por qué `workspace_snapshot` tiene 0 filas: ninguna petición ha llegado nunca a Postgres en producción. La ruta de persistencia en Postgres tampoco se ejecuta en ningún test ni job de CI, y la primera carga hace alrededor de 57 escrituras completas del snapshot, cada una con una conexión nueva.

El motor está sólido: aritmética Decimal dentro de `packages/pricing`, RLS activado y forzado en las 22 tablas, bloqueo QO contra QP en el matcher y en el cambio manual, cero llamadas a LLM en runtime y cero afirmaciones de cumplimiento NOM. El resto son datos y textos de demo que delatan andamiaje de pruebas, más errores de catálogo que una persona de mostrador detecta en segundos.

---

## 2. Recomendación

**No agendar la demo en la URL de Vercel hasta cerrar los dos P0 y pasar un ensayo completo en ese mismo despliegue.**

Orden recomendado:

1. **Hoy, sin código** — comprobaciones operativas (sección 8): variables de entorno en Vercel y el permiso del rol `voltquote_app` en Supabase. Deciden si el P0 de persistencia es de código o también de configuración.
2. **PR A — entrada a la demo y paridad Vercel** (hallazgos 1 y 3). Puede empezar ya. No toca archivos de PR #12 ni PR #16.
3. **PR B — datos de demo y matching** (hallazgos 6, 7 y 8 en su parte de datos). En paralelo con A. Sin frontera sensible.
4. **PR C — persistencia e interfaz de cotización** (hallazgos 2, 4, 5, 9, 10 y la parte de interfaz de 7 y 8). Comparte `store.ts` y `quote-service.ts` con PR #12 y PR #16, así que va después de ellos. Si tardan más de un día, adelantar solo el commit del hallazgo 2 sobre `main` y que PR #12 haga rebase.
5. **Ensayo** en el despliegue real con el guion de la sección 8.

**Conjunto mínimo para una demo defendible:** hallazgos 1, 2, 4, 10 y la parte de nombres de 8 (obras y cliente "trampa"), más el runbook. Los demás se ordenan por prioridad.

**Decisión pendiente del dueño del producto:** el mecanismo de entrada a la demo. La recomendación es un código de acceso por variable de entorno que emite una cookie `HttpOnly` firmada. Mantiene el fail-closed (sin la variable, sigue respondiendo 401) y es el cambio más pequeño. Alternativas: Supabase Auth con enlace mágico, o presentar desde el host con identidad firmada que asume `AGENTS.md`. Cualquiera toca la frontera de auth y requiere `needs-human-review`.

**Backlog:** ninguna de estas tareas existe en `roadmap/BACKLOG.json` (36 tareas revisadas). `AGENTS.md` pide que el trabajo salga de ese archivo, así que cada PR debe agregar su tarea y regenerar `roadmap/Mapa_VoltQuote.html`.

---

## 3. Los 10 hallazgos principales

### 1. Vercel devuelve 401 en toda la API y no hay forma de entrar — `P0` `[VIVO]`

- **Dónde está:**
  - `src/lib/viewer-identity.ts:26-28` — `isHostedViewerMode()` es verdadero siempre que exista `process.env.VERCEL`.
  - `src/lib/http.ts:13-20` — `withTenant` devuelve tal cual el 401 de `requireIdentity`.
  - `cursor/identity.js:146-148` — el viewer de desarrollo se niega cuando `VERCEL` está presente. La única identidad válida es el header firmado `x-cursor-identity-v2`, que Vercel nunca envía.
  - `src/components/actor-identity.tsx:10-11` — muestra "Sin sesión" sin enlace ni acción.
  - `src/lib/api-client.ts:11` — espera `error.message`; el 401 trae `error` como cadena y la interfaz muestra "Error 401".
  - No existen `middleware.ts`, `app/api/auth/**` ni página de login.
- **Qué pasa en la demo:** el prospecto abre la URL y ve "Sin sesión", tres veces "Error 401" en rojo (`app/page.tsx:304-306`) y la tabla vacía con "No hay RFQs con esos filtros. Cambia el estado, el comprador o la obra." (`app/page.tsx:376`), que sugiere un problema de filtros. No se puede crear ni abrir ninguna cotización.
- **Arreglo recomendado:**
  - Sesión de demo fail-closed: código de acceso por variable de entorno → cookie `HttpOnly` firmada con HMAC y expiración corta → `actor_id` opaco.
  - Archivos nuevos: `src/lib/demo-session.ts`, `app/api/auth/demo/route.ts` (Zod, límite de intentos, sobre de error en español), `app/entrar/page.tsx`.
  - `withTenant` acepta la cookie además del header. El estado sin sesión muestra el botón "Entrar a la demo". `api-client.ts` entiende el formato `{error: "…"}`.
  - **Esfuerzo:** `M`. **Frontera sensible:** sí (`viewer-identity.ts`, `http.ts`, `app/api/auth/`).
  - **Test de regresión:** vitest de `withTenant` con `VERCEL=1` (sin cookie → 401 con sobre en español; cookie válida → 200; cookie alterada o expirada → 401; variable ausente → 401). Playwright con `VERCEL=1`: `/` renderiza 200 con el botón y, tras entrar, carga la bandeja.

### 2. La primera carga contra Supabase vacío es lenta, frágil y nunca se ha probado — `P0` `[V]`

- **Dónde está:**
  - `src/lib/store.ts:144-167` — `withAppClient` crea un `pg.Pool` nuevo y lo cierra en cada llamada. No hay `connectionTimeoutMillis`, `statement_timeout` ni opción `ssl`. `pool.connect()` (línea 145) queda fuera del `try`.
  - `src/lib/quote-service.ts:716-766` — `ensureSeededInbox` llama a `persistNewRfq` por cada Golden RFQ (55 o más), y cada llamada ejecuta `persistStore` (línea 712): una reescritura completa del JSON por RFQ.
  - `app/page.tsx:61-82` — la bandeja dispara tres peticiones en paralelo y las tres intentan sembrar. `store.ts:191` omite el chequeo de revisión cuando todavía no hay fila.
  - `store.ts:160-164` — reenvía `error.message` de pg sin traducir.
  - `packages/schema/migrations/004_wave2_connectors.sql:194-204` — crea `voltquote_app`, pero no hay `GRANT voltquote_app TO <rol de conexión>`. CI lo oculta porque se conecta como superusuario.
  - `src/lib/sandbox-data.ts:113-122` — `data/sandbox/` está en `.gitignore`; cada arranque en frío regenera 2,500 SKUs y los Excel en `/tmp`.
  - No hay ningún `maxDuration` en `app/`.
- **Qué pasa en la demo:** al resolver el hallazgo 1, la primera visita deja "Cargando sandbox (2,500 SKUs / Golden RFQs)…" durante unas 57 conexiones TLS seguidas a Supabase, con riesgo de "Error 504". Las peticiones paralelas pueden mostrar "El workspace cambió en otra solicitud; recarga". Si falta el permiso del rol, toda la app responde 500 con un mensaje en inglés que expone nombres de rol y tabla. Si Supabase está pausado, el spinner no termina. Nada queda en los logs de Vercel.
- **Arreglo recomendado:**
  - Pool único a nivel de módulo (`max` 1–2), con timeouts de conexión y de sentencia y `ssl` explícito.
  - Sembrar en memoria y persistir una sola vez. Serializar la siembra con `pg_advisory_xact_lock` dentro de la misma transacción.
  - Traducir los errores de pg a un mensaje en español y registrar solo el código de error, sin secretos ni datos de clientes.
  - `export const maxDuration = 60` en las rutas de RFQs.
  - Antes de tocar código: `SELECT pg_has_role(current_user, 'voltquote_app', 'SET');` en Supabase. Si da falso, el permiso va en una migración.
  - **Esfuerzo:** `L`. **Frontera sensible:** aplica el "Postgres BFF Persistence Invariant" de `AGENTS.md`; una migración de permisos toca `packages/schema/migrations/`.
  - **Colisión:** PR #12 modifica `store.ts`; PR #16 modifica `quote-service.ts`.
  - **Test de regresión:** `npm run test:db` contra Postgres real con un rol de conexión no superusuario: tabla vacía → siembra → una sola fila y como máximo 2 escrituras; tres hidrataciones concurrentes sin 409; conflicto de revisión que revierte limpio.

### 3. CI nunca prueba la configuración de producción — `P1` `[V]`

- **Dónde está:**
  - `playwright.config.ts:22-34` — arranca `next start` sin `VERCEL` ni `DATABASE_URL`: almacén en archivo e identidad de desarrollo. `tests/e2e/quote-flow.spec.ts:8` afirma "Dev Viewer (local/dev)".
  - `apps/web/vitest.config.ts:14-17` — fuerza `VOLTQUOTE_STORE: "file"`.
  - `apps/web/test/security-hardening.test.ts:275-286` — borra `VERCEL` antes de probar identidad.
  - `packages/schema/test/rls.test.ts` — solo prueba RLS de `sku`, como superusuario.
  - `scripts/check-agents-md.mjs:32` — el lint exige `https://voltquote.apps.grok.bot`, igual que `AGENTS.md:5,24,146`, `.cursor/rules/agents-md-always.mdc:13` y `roadmap/BACKLOG.json:6,434,787`.
- **Qué pasa en la demo:** los hallazgos 1 y 2 llegaron a producción con CI en verde. La próxima regresión del mismo tipo también pasará.
- **Arreglo recomendado:**
  - Proyecto de Playwright "paridad Vercel" en un archivo aparte (`playwright.hosted.config.ts`, para no chocar con PR #12) con `VERCEL=1` y `DATABASE_URL` apuntando al Postgres del job, con rol de conexión no superusuario.
  - Prueba de humo contra el despliegue con `VOLTQUOTE_E2E_URL`, que el config ya soporta.
  - Corregir la URL en `AGENTS.md`, el lint y el backlog; documentar las variables de Vercel en `.env.example`.
  - **Esfuerzo:** `M`. **Frontera sensible:** sí (`AGENTS.md`, `scripts/check-agents-md.mjs`, `.github/workflows/`).
  - **Test de regresión:** los specs nuevos y una aserción del lint para la URL correcta.

### 4. El PIN de supervisor puede dejar bloqueado al presentador — `P1` (`P0` si falta la variable) `[V]`

- **Dónde está:**
  - `src/lib/quote-service.ts:1115-1119` — sin `VOLTQUOTE_SUPERVISOR_PIN`, todo intento responde "PIN de supervisor inválido" y cuenta como fallo.
  - `src/lib/pin-rate-limit.ts:3-4,12` — 5 fallos bloquean 15 minutos. El estado vive en un `Map` en memoria por instancia. No hay forma de reiniciarlo.
  - `app/rfqs/[id]/page.tsx:570` — la pista dice "usa el PIN de supervisor configurado". La interfaz ignora `retry_after_seconds`.
- **Qué pasa en la demo:** el momento estrella (autorizar margen bajo piso) falla aunque el PIN esté bien escrito, y al quinto intento queda bloqueado 15 minutos sin explicación. Entre instancias de Vercel el bloqueo aparece y desaparece.
- **Arreglo recomendado:**
  - Responder 503 `PIN_NOT_CONFIGURED` ("El PIN de supervisor no está configurado en este entorno") sin contar el intento.
  - Mostrar los minutos restantes del bloqueo.
  - Runbook: definir la variable en Vercel y redesplegar.
  - **Esfuerzo:** `S`. **Frontera sensible:** sí (PIN).
  - **Test de regresión:** vitest (sin variable → 503 y cero fallos registrados) y Playwright con desbloqueo exitoso desde la interfaz.

### 5. La carga de archivos promete formatos que no procesa — `P1` `[V]`

- **Dónde está:**
  - `app/page.tsx:259` — `accept=".xlsx,.xls,.csv,.pdf,.jpg,.jpeg,.png"`.
  - `src/lib/quote-service.ts:1050-1060` — PDF e imágenes no se leen: se crea una partida falsa "Documento X — pegar partidas o cargar Excel/CSV para extracción", cantidad 1 PZA, que entra al matcher.
  - `.xls` falla siempre (ExcelJS no lee BIFF) con un mensaje sobre encabezados `[L]`.
  - CSV sin encabezado se rechaza, aunque el texto de ayuda lo ofrece `[L]`.
  - `src/lib/upload-limits.ts:4` — tope de 5 MB, pero Vercel corta en 4.5 MB antes y el cliente muestra "Error 413" `[D]`.
  - El tipo de archivo se decide por nombre, sin firma de bytes ni escaneo de malware `[L]`.
- **Qué pasa en la demo:** el prospecto arrastra el PDF de su requisición y obtiene una cotización de una partida absurda en rojo. Con un `.xls` exportado de su ERP recibe un error que no corresponde.
- **Arreglo recomendado:**
  - Rápido (`S`): quitar `.pdf/.jpg/.png/.xls` del `accept` y responder 415 en español ("Por ahora aceptamos Excel .xlsx, CSV o texto pegado"). Validar tamaño en el cliente a 4 MB. Validar firma de bytes.
  - Completo (`L`): cuando entre PR #16, reutilizar su `extractPdfTextLayer` (`src/lib/inbound/email-parser.ts`) para PDF con capa de texto.
  - **Frontera sensible:** `upload-limits.ts`. **Colisión:** `quote-service.ts` con PR #16.
  - **Test de regresión:** vitest (PDF → 415 en español) y Playwright con carga exitosa de CSV y XLSX desde la interfaz.

### 6. RFQs en lenguaje natural de mostrador fallan o cotizan mal — `P1` `[D]`

- **Dónde está:** `services/ai-matching/src/slang.ts`
  - `:339` — "3 rollos de 100 m" se lee como 100 m y **cotiza 1 rollo en vez de 3**.
  - `:95-98` — "cable del 12" no detecta calibre y queda sin coincidencia.
  - `:339` — "50 mt" no cuenta como metros.
  - `:343` — "2 cajas de cable 12" termina en error de unidad.
  - `:306` contra `:310` — "centro de carga QO 8 espacios" se clasifica como pastilla.
  - `:164` y `:20-31` — sin alias para Cutler-Hammer ni Bticino.
- **Qué pasa en la demo:** el prospecto escribe su propio pedido y la mitad sale en rojo. El caso de los rollos es peor: sale en amarillo con una cantidad equivocada.
- **Arreglo recomendado:** ampliar patrones y alias en `slang.ts`; agregar Golden RFQs "habla de mostrador" en `packages/sandbox/src/golden.ts`.
  - **Esfuerzo:** `M`. **Frontera sensible:** no.
  - **Test de regresión:** un caso por frase en `services/ai-matching/test/matching.test.ts`, más `npm run eval`. Escribir primero los tests: confirman o descartan cada deducción.

### 7. Precios y catálogo que un mostrador detecta en segundos — `P1`

- **Dónde está:**
  - **Error de moneda en pantalla** `[V]`: `app/rfqs/[id]/page.tsx:716` usa `formatMxn(item.list_price)`, pero `searchCatalog` devuelve el precio en su moneda original (`quote-service.ts:1472-1473`). Un QO120 con lista en USD aparece como "$7.80".
  - `packages/sandbox/src/catalog.ts` `[L]`:
    - `:41-42` — pastillas de 1 polo a 100 A y ABB SH200 hasta 100 A, que no existen.
    - `:498` — voltajes invertidos en fusibles KTN-R y A6D.
    - `:578` — poliducto con unidad `RLL100` y factor 50.
    - `:767` — MCCB Siemens 3VA y ABB Tmax a cerca de 1/18 del precio de PowerPact.
    - `:778-780` — conduit, charola y gabinetes al mismo precio sin importar medida; GFCI a unos $28.
    - `:729` — 55% de pastillas en USD al azar por SKU, dentro de una misma línea de producto.
  - `packages/schema/src/types.ts:502` — tipo de cambio fijo 20.45, sin fuente ni fecha `[L]`.
- **Qué pasa en la demo:** un precio visiblemente erróneo en una herramienta de cotización acaba con la credibilidad del resto, aunque el total esté bien calculado.
- **Arreglo recomendado:**
  - El servidor devuelve el precio en MXN ya calculado por `packages/pricing`, más la moneda de origen; la interfaz solo formatea.
  - Corregir el generador: amperajes por familia, mapa clase→voltaje, factor 100 para `RLL100`, precios por medida, moneda por línea de producto.
  - **Esfuerzo:** `M`. **Frontera sensible:** no para `packages/sandbox`; el arreglo de moneda consume `packages/pricing` sin cambiar su matemática. **Colisión:** `app/rfqs/[id]/page.tsx` con PR #12.
  - **Test de regresión:** invariantes en `packages/sandbox/test/sandbox.test.ts` y vitest de búsqueda con un SKU en USD.

### 8. El andamiaje de pruebas se ve en pantalla y en textos para el cliente — `P1` `[V]`

- **Dónde está:**
  - `quote-service.ts:755-756` — el título del Golden se usa como `project_name`. La columna "Obra" y el texto de WhatsApp para el cliente muestran "UoM 100x trap 100 metros rollo", "Trampa QO vs ABB DIN", "Trampa cable sin calibre" (`packages/sandbox/src/golden.ts:382-567`).
  - `packages/sandbox/src/customers.ts:59` — cliente "Cuenta Precio Especial — trampa de margen", RFC `TRAP010101MN4`.
  - `catalog.ts:158-162,690-702` — cerca de 1,377 de 2,500 SKUs son `FILL-0000 … LOTE n`, visibles en el buscador (conteo por lectura de código).
  - Enums crudos: `INDUSTRIAL_MRO` en el PDF del cliente (`src/lib/pdf/quote-document.tsx:66`), `APPROVED` en la vista previa (`app/rfqs/[id]/preview/page.tsx:87`) `[L]`.
  - Mezcla de idiomas: "Sin match", "Top-3", "UoM", "Cargando workspace…", "Golden RFQ Sandbox", "Cmd+Enter", "Revisión Traffic-Light" (`app/layout.tsx:9`), valor inicial `GOLD-TRAP-01` (`app/page.tsx:46`).
  - `quote-document.tsx:99` — la fórmula de conversión interna se imprime en el PDF.
- **Qué pasa en la demo:** la bandeja parece una suite de pruebas. Si el presentador copia el resumen de WhatsApp, el cliente lee "Obra / Proyecto: Trampa QO vs ABB DIN".
- **Arreglo recomendado:**
  - Nombres de obra realistas en un campo aparte; `title` se queda para el eval.
  - Renombrar al cliente trampa y corregir RFCs.
  - Mapas de etiquetas en español para segmento, estado y canal en un `src/lib/labels.ts` nuevo.
  - Ocultar `FILL-` del buscador o sustituirlos por herrajes reales.
  - Pase de redacción (detalle en la sección 4.P).
  - **Esfuerzo:** `M`. **Frontera sensible:** no.
  - **Test de regresión:** test de sandbox que prohíba `/tramp|trap|golden|fill/i` en campos visibles; vitest de etiquetas; snapshot del resumen de WhatsApp.

### 9. La revisión por excepciones no reacciona y los candados tienen huecos en selección manual — `P1`

- **Dónde está:**
  - `quote-service.ts:364` — `traffic_light` viene solo del motor. Confirmar unidad, equivalente, cobre o margen no lo cambia, así que `src/lib/exception-review.ts:11-17` sigue listando la partida y los contadores 🔴🟡🟢 no bajan `[V]`.
  - `quote-service.ts:1317` — "Aprobar Verdes" solo escribe `green_confirmed_by_user_id`, que nada lee. Muestra "Líneas verdes aprobadas" y no cambia nada `[V]`.
  - `app/rfqs/[id]/page.tsx:452-541` — las amarillas por `AMBIGUOUS_MATCH` o `POLES_UNCONFIRMED` no explican el motivo. La confianza casi siempre dice "100%" (`quote-service.ts:619`) `[L]`.
  - **Candados** `[D]`:
    - `quote-service.ts:1188` compara contra el SKU actual, no contra la serie solicitada. Si la partida no tiene SKU, el candado no corre; un cambio en dos pasos lo evade `[V]` en cuanto al código, `[D]` en cuanto al efecto.
    - `src/lib/approval-gates.ts:33-35` exige el aviso NOM solo para `EQUIVALENT`; las selecciones `MANUAL` de otra marca lo omiten.
    - `match.ts:478-483` — "pastilla 1x20" sin marca elige familia por existencia y la marca como `EXACT`.
- **Qué pasa en la demo:** el presentador resuelve tres excepciones y el contador sigue igual; el argumento de "solo revisas excepciones" (PR #15) no se sostiene. Un prospecto técnico puede forzar a mano un QO en una partida que pedía QP sin advertencia, lo que choca con el objetivo de 0% de cambios inseguros.
- **Arreglo recomendado:**
  - Estado de revisión separado del semáforo (pendiente / resuelta), derivado de las confirmaciones, sin recalcular precios.
  - Mostrar el motivo de cada amarilla en español.
  - Que "Aprobar Verdes" marque visiblemente o se retire.
  - Candado contra la familia solicitada en el RFQ; aviso NOM también para `MANUAL` de otra marca.
  - **Esfuerzo:** `M`. **Frontera sensible:** sí si se toca `approval-gates.ts`. **Colisión:** `quote-service.ts` (PR #16) y `app/rfqs/[id]/page.tsx` (PR #12).
  - **Test de regresión:** vitest (confirmar unidad saca la partida de `exceptions`; cambio manual a otra familia en partida sin SKU → 422) y Playwright (el contador baja).

### 10. El reloj congelado ya venció: vigencias anteriores a la emisión — `P1` desde el 23-dic-2026 `[V]`

- **Dónde está:**
  - `src/lib/types.ts:18` — `SANDBOX_NOW_ISO = "2026-12-20T12:00:00-06:00"`.
  - `src/lib/pricing-bridge.ts:118-121` — la vigencia es ese instante más 2 días (con cobre) o 7 días (sin cobre): 2026-12-22 y 2026-12-27.
  - `src/lib/pdf/render-quote-pdf.ts:43` — la emisión usa el reloj real.
  - `src/lib/money.ts:128-129` — "Cobre vigente · 44h restantes" no cambia nunca `[L]`.
  - `services/erp-connectors/src/tier1/parser.ts:369` — los catálogos importados reciben la fecha real, que da edad negativa contra el reloj congelado `[L]`.
  - `quote-service.ts:760` — los folios sembrados llevan el año fijo: `COT-2026-0001`.
- **Qué pasa en la demo:** el PDF dice "Emisión: 14/01/2027 · Vigencia: 22/12/2026". La frescura de cobre a 48 h, que es un diferenciador, se ve rota.
- **Arreglo recomendado:** reloj real en runtime. Las fechas de precio del seed se guardan como desplazamiento respecto al ancla y se recorren al cargar (`sandbox-data.ts`). Los tests siguen inyectando un reloj fijo.
  - **Esfuerzo:** `M`. **Frontera sensible:** sí (`src/lib/pricing-bridge.ts`). No cambia la matemática de `packages/pricing`.
  - **Test de regresión:** vitest con reloj simulado en 2027-01-15: vigencia ≥ emisión, el SKU trampa sigue vencido y los frescos siguen vigentes.

---

## 4. Inventario exhaustivo por área

Los identificadores permiten referenciar cada punto desde un PR o una tarea del backlog. La columna "Top 10" indica a qué hallazgo principal pertenece.

### 4.A Entrada, identidad y sesión

| ID | Prio | Evid. | Hallazgo | Dónde | Top 10 |
| --- | --- | --- | --- | --- | --- |
| A1 | P0 | `[VIVO]` | Toda ruta `/api/*` responde 401 en Vercel. | `src/lib/http.ts:13-20`, `src/lib/viewer-identity.ts:26-28`, `cursor/identity.js:146-148` | 1 |
| A2 | P0 | `[V]` | No hay login, `middleware.ts` ni `app/api/auth/**`. | Árbol de rutas de `origin/main` | 1 |
| A3 | P0 | `[V]` | El 401 se muestra como "Error 401" tres veces y con un estado vacío engañoso. | `src/lib/api-client.ts:11`, `app/page.tsx:304-306,376` | 1 |
| A4 | P1 | `[L]` | El selector de Golden RFQ queda vacío, pero "Cargar Golden RFQ" sigue habilitado y también devuelve 401. | `app/page.tsx:284-300` | 1 |
| A5 | P2 | `[V]` | El cuerpo del 401 no usa el sobre de error en español: `{"error":"unauthorized","reason":"missing_header"}`. | `cursor/identity.js:245-248` | 1 |
| A6 | P2 | `[L]` | Sin `CURSOR_APP_ID`, incluso un token real fallaría con `app_id_unset`. | `cursor/identity.js:79-81` | 1 |
| A7 | P2 | `[L]` | Con identidad válida, todos los visitantes se mapean al mismo usuario REP y al distribuidor sandbox. Aceptable para demo. | `src/lib/tenant.ts:25-46` | — |
| A8 | P2 | `[L]` | `VOLTQUOTE_SANDBOX=1` solo cambia la bandera visual `sandbox_mode`, y solo fuera de producción. No es un bypass. | `app/api/session/route.ts:6-12` | — |
| A9 | P2 | `[L]` | Un error distinto de 401 en `ActorIdentity` tumbaría el layout raíz. | `src/components/actor-identity.tsx:13` | — |

### 4.B Persistencia y Postgres

| ID | Prio | Evid. | Hallazgo | Dónde | Top 10 |
| --- | --- | --- | --- | --- | --- |
| B1 | P0 | `[V]` | Un `pg.Pool` nuevo por llamada, cerrado al terminar. | `src/lib/store.ts:144,167` | 2 |
| B2 | P0 | `[V]` | La siembra persiste el snapshot completo una vez por Golden RFQ (55 o más) y una vez al final. | `quote-service.ts:712,716-766` | 2 |
| B3 | P0 | `[V]` | Sin timeouts de conexión ni de sentencia; sin opción `ssl`; sin reintentos. | `store.ts:144` | 2 |
| B4 | P1 | `[V]` | `pool.connect()` fuera del `try`: un fallo de conexión cae en "Error interno" genérico y omite `pool.end()`. | `store.ts:145`, `http.ts:38-41` | 2 |
| B5 | P1 | `[V]` | Los errores de pg llegan a la interfaz en inglés y exponen nombres de rol y tabla. | `store.ts:160-164` | 2 |
| B6 | P1 | `[V]` | Falta `GRANT voltquote_app TO <rol de conexión>` en las migraciones. | `004_wave2_connectors.sql:194-204` | 2 |
| B7 | P1 | `[?]` | No se sabe si el rol de conexión de Supabase puede hacer `SET ROLE voltquote_app`. Si no puede, toda llamada da 500. | Supabase | 2 |
| B8 | P1 | `[V]` | Carrera en la primera carga: tres peticiones paralelas siembran; sin fila previa no hay chequeo de revisión; la segunda escritura da 409. | `app/page.tsx:61-82`, `store.ts:191-193` | 2 |
| B9 | P1 | `[L]` | El `SELECT … FOR UPDATE` de lectura corre en su propia transacción y se libera de inmediato; no protege nada. | `store.ts:175` | 2 |
| B10 | P1 | `[L]` | El almacén vive en un `Map` de `globalThis` que `hydrateStore` reemplaza en cada petición. Con peticiones concurrentes en una instancia se pueden perder escrituras. | `store.ts:41-48,215,229` | 2 |
| B11 | P1 | `[V]` | Sin `DATABASE_URL`, o con `VOLTQUOTE_STORE=file`, el almacén cae a un JSON en `os.tmpdir()` por instancia, sin aviso. | `store.ts:72-75,133-135` | menor |
| B12 | P2 | `[V]` | `persistStore` incrementa `revision` antes de escribir, y los servicios mutan memoria antes del commit. `AGENTS.md` de main pide lo contrario. | `store.ts:230`, `AGENTS.md:46-50` | 2 |
| B13 | P2 | `[L]` | El evento de auditoría `EXPORT_PDF` se agrega después de persistir y se pierde al rehidratar. | `src/lib/pdf/render-quote-pdf.ts:64-76` | — |
| B14 | P2 | `[L]` | Cada PDF se guarda en base64 dentro del snapshot; la exportación a ERP hace lo mismo. El blob crece con cada ensayo. | `render-quote-pdf.ts:89-100`, `src/lib/erp-order-export.ts:209` | menor |
| B15 | P2 | `[L]` | Muchas conexiones por operación: listar RFQs 2, editar una partida cerca de 4, descargar PDF cerca de 8. | `quote-service.ts:717,1161-1162`, `customer-service.ts:145` | 2 |
| B16 | P2 | `[L]` | El blob guarda todos los RFQs, clientes, hasta 5,000 eventos de auditoría y 2,000 registros de idempotencia. | `src/lib/upload-limits.ts:5-7` | — |
| B17 | P2 | `[?]` | Con `pg` 8.23.1, `sslmode=require` se trata como verificación completa y puede fallar contra la cadena de Supabase. Depende de la URL configurada. | `package-lock.json` | 2 |
| B18 | P2 | `[?]` | No se sabe si `DATABASE_URL` usa el pooler (6543) o la conexión directa (5432, solo IPv6). | Vercel | 2 |
| B19 | P2 | `[L]` | El lint de migraciones solo comprueba `ENABLE ROW LEVEL SECURITY` sobre una lista fija de 22 tablas. No comprueba `FORCE` ni políticas, ni descubre tablas nuevas. | `packages/schema/src/lint-migrations.ts:11-56` | — |
| B20 | P2 | `[L]` | `schema_migrations` no tiene RLS. No es tabla de tenant, pero sería legible por la Data API de Supabase. | `scripts/db-migrate.sh:45` | — |

### 4.C Vercel y serverless

| ID | Prio | Evid. | Hallazgo | Dónde | Top 10 |
| --- | --- | --- | --- | --- | --- |
| C1 | P0 | `[V]` | Cada arranque en frío regenera el catálogo: 2,500 SKUs, Excel de Golden y dos xlsx de 2,500 filas, más el índice del matcher. | `src/lib/sandbox-data.ts:113-131`, `packages/sandbox/src/generate.ts:115-150` | 2 |
| C2 | P1 | `[V]` | Ningún `maxDuration` en `app/`. Todas las rutas usan `runtime = "nodejs"`. | `app/**` | 2 |
| C3 | P1 | `[?]` | No se sabe si el proyecto usa Fluid Compute ni el timeout efectivo. | Vercel | 2 |
| C4 | P1 | `[V]` | Estado en memoria por instancia: bloqueo de PIN, overlay de catálogo, caché de catálogo, `ingestByTenant`. | `pin-rate-limit.ts:12`, `catalog-overlay.ts:14`, `sandbox-data.ts:50-51`, `catalog-import.ts:82` | 4 |
| C5 | P2 | `[L]` | Los 20 o más Golden de Excel se parsean dos veces durante la siembra. | `quote-service.ts:732-733` | 2 |
| C6 | P2 | `[L]` | `@react-pdf/renderer` está en `serverExternalPackages` con respaldo en `simple-pdf.ts`. Debería funcionar en serverless; no probado en Vercel. | `next.config.ts:16` | — |
| C7 | P2 | `[?]` | No se sabe cuál es el directorio raíz del proyecto en Vercel. Los enlaces simbólicos `apps/web/app` y `apps/web/src` solo importan si la raíz no es la del repo. | Vercel | — |

### 4.D Entrada de RFQ y BOM

| ID | Prio | Evid. | Hallazgo | Dónde | Top 10 |
| --- | --- | --- | --- | --- | --- |
| D1 | — | `[L]` | Texto pegado: funciona de punta a punta. | `quote-service.ts:1047-1049` | — |
| D2 | P1 | `[L]` | CSV funciona, pero exige encabezado con al menos 2 palabras clave. El mensaje de ayuda ofrece "CSV simple cantidad,unidad,descripción", que se rechaza. | `services/ai-matching/src/extract.ts` (`extractCsvBom`), `quote-service.ts:885` | 5 |
| D3 | — | `[L]` | XLSX funciona: ExcelJS, todas las hojas, texto enriquecido y fórmulas. | `quote-service.ts:1016-1039` | — |
| D4 | P1 | `[L]` | `.xls` aceptado por el selector y siempre falla, con un mensaje sobre encabezados. | `app/page.tsx:259` | 5 |
| D5 | P1 | `[V]` | PDF, JPG y PNG aceptados y nunca leídos: se crea una partida falsa que entra al matcher. | `quote-service.ts:1050-1060` | 5 |
| D6 | P1 | `[L]` | Carga mixta: solo se usa el primer Excel o, si no hay, el primer CSV. Los demás archivos se ignoran sin aviso. El texto pegado no se envía junto con archivos. | `quote-service.ts:1014-1015`, `app/page.tsx:252,262` | 5 |
| D7 | P1 | `[D]` | Archivos entre 4.5 y 5 MB: Vercel los rechaza antes que la app y el usuario ve "Error 413". | `src/lib/upload-limits.ts:4`, `api-client.ts:11` | 5 |
| D8 | P2 | `[L]` | Sin validación de tamaño en el cliente para RFQs. La importación de catálogo sí la tiene. | `app/catalog/import/page.tsx:54` | 5 |
| D9 | P2 | `[L]` | Tipo de archivo por nombre; sin firma de bytes ni escaneo de malware. | `quote-service.ts:1014-1015` | 5 |
| D10 | P2 | `[L]` | Reelegir el mismo archivo tras un fallo no hace nada: el valor del input no se reinicia. | `app/page.tsx:260-263` | — |
| D11 | P2 | `[L]` | El mismo error aparece dos veces (`notice` y `create.error`). Los dos botones comparten `create.isPending`, así que crear por texto muestra "Cargando Golden RFQ…". | `app/page.tsx:139,300,304` | — |

### 4.E Revisión, semáforo y edición

| ID | Prio | Evid. | Hallazgo | Dónde | Top 10 |
| --- | --- | --- | --- | --- | --- |
| E1 | P1 | `[V]` | La lista de excepciones y los contadores no cambian tras resolver una partida. | `quote-service.ts:364`, `src/lib/exception-review.ts:11-17` | 9 |
| E2 | P1 | `[V]` | "Aprobar Verdes" no tiene efecto visible. | `quote-service.ts:1317` | 9 |
| E3 | P1 | `[L]` | Las amarillas por `AMBIGUOUS_MATCH`, `POLES_UNCONFIRMED`, `MISSING_SPEC` o `LOW_STOCK` no muestran el motivo. | `app/rfqs/[id]/page.tsx:452-541` | 9 |
| E4 | P1 | `[L]` | Las amarillas se pueden aprobar sin revisión: los candados solo bloquean rojo, conversiones sin confirmar, equivalentes, cobre vencido, margen y encabezado. | `src/lib/approval-gates.ts:29-50` | 9 |
| E5 | P2 | `[L]` | La confianza se recorta con `Math.min(1, …)` tras varios aumentos, así que casi todo muestra "100%". | `quote-service.ts:619`, `src/lib/money.ts:20-23` | 9 |
| E6 | P2 | `[L]` | Cantidad y descuento son inputs no controlados: tras un 422, el campo conserva el valor rechazado. | `app/rfqs/[id]/page.tsx:426,500` | — |
| E7 | P2 | `[L]` | Ediciones rápidas seguidas producen 409 "La cotización cambió; recarga el workspace". Se recupera sola. | `app/rfqs/[id]/page.tsx:75,86`, `quote-service.ts:496` | — |
| E8 | P2 | `[L]` | Los avisos (toasts) nunca se cierran solos. | `app/rfqs/[id]/page.tsx:277-285` | — |
| E9 | P2 | `[L]` | Umbrales: menos de 0.55 es `UNMATCHED` (rojo); menos de 0.9 agrega `AMBIGUOUS_MATCH` (amarillo). | `services/ai-matching/src/match.ts:204,208` | — |

### 4.F PIN de supervisor y margen

| ID | Prio | Evid. | Hallazgo | Dónde | Top 10 |
| --- | --- | --- | --- | --- | --- |
| F1 | P1 | `[V]` | Sin la variable de entorno, ningún PIN puede acertar y cada intento cuenta como fallo. | `quote-service.ts:1115-1119` | 4 |
| F2 | P1 | `[?]` | No se sabe si `VOLTQUOTE_SUPERVISOR_PIN` está definida en Vercel. `.env.example` la trae vacía. | Vercel | 4 |
| F3 | P1 | `[V]` | Bloqueo de 15 minutos tras 5 fallos, en memoria por instancia, sin reinicio. | `src/lib/pin-rate-limit.ts:3-4,12` | 4 |
| F4 | P2 | `[L]` | La interfaz ignora `retry_after_seconds`. | `app/rfqs/[id]/page.tsx` | 4 |
| F5 | P2 | `[L]` | Un solo estado `pin` compartido entre partidas, que nunca se limpia. "Autorizar margen" no muestra estado de espera. | `app/rfqs/[id]/page.tsx:27,564-565` | — |
| F6 | — | `[D]` | Guion para disparar el piso de margen: usar el comprador CLI-0900 antes de crear el RFQ, o subir "Desc." (cables: costo al 80% de lista con piso de 12%, más de ~9% de descuento; pastillas: costo al 72% con piso de 18%, más de ~12%). | `packages/sandbox/src/customers.ts:8-9,59`, `catalog.ts:731-732` | 4 |

### 4.G Salidas: PDF, WhatsApp y ERP

| ID | Prio | Evid. | Hallazgo | Dónde | Top 10 |
| --- | --- | --- | --- | --- | --- |
| G1 | — | `[L]` | "Descargar PDF" está cableado, con respaldo, y se deshabilita con explicación hasta aprobar. | `app/rfqs/[id]/preview/page.tsx:38-72,104-109` | — |
| G2 | P1 | `[L]` | No existe exportación de la cotización a Excel. El único archivo exportable es el pedido para ERP (TXT o CSV). | Árbol de rutas | — |
| G3 | P2 | `[L]` | "Copiar para WhatsApp" en la vista previa no tiene `try/catch`: un fallo del portapapeles es silencioso. En el workspace sí lo tiene. | `preview/page.tsx:214-217` | — |
| G4 | — | `[L]` | "Marcar como Ganada" y "Exportar Pedido a ERP" (Microsip, CONTPAQi, Aspel) están cableados con idempotencia. | `src/components/erp-order-panel.tsx:36-98` | — |
| G5 | P2 | `[L]` | `/api/rfqs/[id]/reprice` no tiene ningún llamador en la interfaz. | Árbol de rutas | — |
| G6 | P2 | `[L]` | Tras aprobar y antes de descargar el PDF, el texto de WhatsApp sigue diciendo "PDF pendiente: aprueba la cotización…". | `src/lib/whatsapp-summary.ts:33` | — |
| G7 | P2 | `[L]` | La respuesta del PDF lleva el header `x-whatsapp-summary` con el nombre del cliente. No es un log, pero es dato de cliente en un header. | `app/api/rfqs/[id]/export/pdf/route.ts:17` | — |
| G8 | P2 | `[L]` | El precio unitario se muestra a 2 decimales sobre un cálculo a 4. Ejemplo: 250 m a 12.3456 muestra $12.35 y total $3,086.40, pero 12.35 × 250 = $3,087.50. | `preview/page.tsx:152`, `quote-document.tsx:104` | menor |
| G9 | P2 | `[V]` | "0 días" en el PDF para clientes de contado. | `quote-document.tsx:67` | 8 |

**Cubierto por PR #12, no contar aquí:** los filtros "Enviada" y "Perdida" y el texto "Borrador → Aprobada → Enviada → Ganada / Perdida" hoy no tienen transición que los alimente en `main` (`app/page.tsx:22-24`, `preview/page.tsx:89-91`). PR #12 agrega `APPROVED → SENT → LOST`.

### 4.H Navegación, `/clientes` e importación de catálogo

| ID | Prio | Evid. | Hallazgo | Dónde | Top 10 |
| --- | --- | --- | --- | --- | --- |
| H1 | — | `[L]` | Páginas en `main`: `/`, `/clientes`, `/clientes/[id]`, `/catalog/import`, `/rfqs/[id]`, `/rfqs/[id]/preview`. Todos los enlaces apuntan a rutas existentes. | `app/**/page.tsx` | — |
| H2 | — | `[L]` | `/clientes` funciona (lista, búsqueda, alta) una vez resuelta la autenticación. | `app/clientes/page.tsx` | — |
| H3 | P1 | `[V]` | La importación de catálogo vive en un `Map` en memoria y se pierde en arranque en frío o en otra instancia, pese al texto "ya se pueden buscar y cotizar". | `src/lib/catalog-overlay.ts:14`, `app/catalog/import/page.tsx:247` | menor |
| H4 | P2 | `[L]` | Un RFQ ligado a un SKU importado vuelve a "sin coincidencia" cuando el SKU desaparece. | `quote-service.ts:327-333` | menor |
| H5 | P2 | `[L]` | "Descargar plantilla de ejemplo" es un enlace directo a la API; con 401 el navegador muestra el JSON crudo. | `app/catalog/import/page.tsx:115` | 1 |
| H6 | P2 | `[L]` | Sin `error.tsx`, `loading.tsx` ni `not-found.tsx`. El 404 sale en inglés. | `app/` | menor |

### 4.I Catálogo demo

Conteo por lectura de código `[L]`: 998 SKUs reales (441 cables, 120 pastillas, 18 MCCB, 60 centros de carga, 120 contactores, 90 fusibles, 72 dispositivos, 53 conduit y charola, 24 gabinetes y luminarias), unos 1,377 de relleno y 125 duplicados "sucios" para llegar a 2,500.

| ID | Prio | Evid. | Hallazgo | Dónde | Top 10 |
| --- | --- | --- | --- | --- | --- |
| I1 | P1 | `[V]` | Cerca del 55% del catálogo es relleno `FILL-0412 CAJA REGISTRO 1/2 IN GALV LOTE 412`, buscable y emparejable. | `catalog.ts:158-162,690-702` | 8 |
| I2 | P1 | `[L]` | Amperajes inexistentes: 1 polo a 100 A en todas las familias; ABB SH200 con 15, 30, 70 y 100 A (el real llega a 63 A en pasos IEC). | `catalog.ts:41-42,289-291` | 7 |
| I3 | P1 | `[L]` | Números de parte ABB sin letra de curva (`S201-20` en vez de `S201-C20`). | `catalog.ts:396-398` | 7 |
| I4 | P1 | `[L]` | Voltajes de fusible invertidos: KTN-R (250 V real) como 600 V; Mersen A6D (600 V real) como 250 V. Dos Golden RFQs repiten el error. | `catalog.ts:498` | 7 |
| I5 | P1 | `[L]` | Poliducto con unidad `RLL100` y factor 50. `packages/pricing/src/uom.ts:188` fija `RLL100 → 100`. | `catalog.ts:578,590` | 7 |
| I6 | P2 | `[L]` | Números de parte inventados para contactores y MCCB: "LC1D9-24", "3RT9-24", "AF9-24", "3VA13…", "TMAXT3…". | `catalog.ts:345,354,457` | 7 |
| I7 | P2 | `[L]` | Watts guardados en el campo de amperes; productos inexistentes como LED-T8 de 50 W. | `catalog.ts:683` | 7 |
| I8 | P2 | `[L]` | Calibres gruesos (1/0 a 4/0) en rojo, blanco, verde y azul en rollo de 100 m, poco usual. | `catalog.ts:212-216` | 7 |
| I9 | P1 | `[L]` | Precios: MCCB 3VA y Tmax de 3 polos 100–250 A entre $1.3k y $3.3k MXN, cerca de 1/18 de PowerPact. | `catalog.ts:767` | 7 |
| I10 | P1 | `[L]` | Precio plano sin escala por medida: conduit, conexiones y charola ($54 por tramo de 3 m de 1/2" a 2"); gabinetes ($850 de 20×20 a 80×80 cm); GFCI 20 A a $28; QO 3 polos 100 A a unos $1,440. | `catalog.ts:778-780` | 7 |
| I11 | P1 | `[L]` | Moneda al azar por SKU: 55% de pastillas, contactores y fusibles en USD dentro de una misma línea. | `catalog.ts:729` | 7 |
| I12 | P2 | `[L]` | Tipo de cambio fijo 20.45, duplicado en `catalog.ts:730`, sin fuente ni fecha (DOF o Banxico FIX). | `packages/schema/src/types.ts:502` | 7 |
| I13 | — | `[L]` | Plausibles: THW calibre 12 a $11.4–13.4 por metro; rollo de 100 m a $1,141–1,339; QO120 a $147–173 MXN. | `catalog.ts:751,767` | — |

### 4.J Clientes demo

| ID | Prio | Evid. | Hallazgo | Dónde | Top 10 |
| --- | --- | --- | --- | --- | --- |
| J1 | P1 | `[V]` | Cliente "Cuenta Precio Especial — trampa de margen", RFC `TRAP010101MN4`, visible en selectores y en `/clientes`. | `packages/sandbox/src/customers.ts:59` | 8 |
| J2 | P2 | `[L]` | Personas morales con RFC de 13 caracteres (deben ser 12) y dígitos en patrón alfabético evidente (AB1, CD2, EF3…). | `customers.ts:53,55-58` | 8 |
| J3 | P2 | `[V]` | Todos los RFQ sembrados pertenecen a un solo comprador (CLI-0482), salvo el de la trampa de margen. | `quote-service.ts:723` | 8 |
| J4 | P2 | `[L]` | Datos de crédito pobres: plazos solo de 0 o 30 días; todos `ACTIVE`; listas llamadas `TIER_*` y `LISTA_BASE`. | `customers.ts:73-74` | — |
| J5 | P2 | `[L]` | Usuarios con nombre de marcador: "Mariana Ventas Internas", "Carlos Supervisor"; RFC del distribuidor `DEN010101DN1`. | `src/lib/sandbox-data.ts:137,159,167` | 8 |

### 4.K Precios, unidades, IVA y la regla de cero matemáticas fuera del motor

| ID | Prio | Evid. | Hallazgo | Dónde | Top 10 |
| --- | --- | --- | --- | --- | --- |
| K1 | P1 | `[V]` | El buscador de catálogo muestra precios en USD formateados como MXN. | `app/rfqs/[id]/page.tsx:716`, `quote-service.ts:1472-1473` | 7 |
| K2 | P1 | `[L]` | Recalculo real fuera de `packages/pricing`: para descuentos manuales, el BFF recalcula subtotal de línea, margen e IVA. Usa funciones del paquete, pero la aritmética corre en el BFF y omite el resto de `priceLine` (por ejemplo, el chequeo de valores atípicos). Roza el invariante "Zero LLM Math" en su parte de "el BFF no recalcula". | `src/lib/pricing-bridge.ts:85-101` | — |
| K3 | — | `[L]` | Marcadores inofensivos: `currency_original: "MXN"` y `line_iva: 0` que `priceQuote` vuelve a calcular. | `quote-service.ts:419,431-432` | — |
| K4 | — | `[L]` | Solo formato, correcto: `toFixed` de tipo de cambio y margen; redondeo de centavos; importe con letra; horas restantes de cobre. | `quote-service.ts:462,467`, `src/lib/money.ts` | — |
| K5 | — | `[L]` | No hay `* 1.16` ni aritmética con `0.16` en `src/` ni `app/`. El único `"0.16"` es una cadena de despliegue. | `quote-service.ts:464` | — |
| K6 | — | `[L]` | IVA: `computeIva` sobre el subtotal sumado; `IVA_RATE = 0.16`. La etiqueta "16%" está fija en todas las salidas. | `packages/pricing/src/engine.ts:104-111,323-339` | — |
| K7 | P2 | `[L]` | No hay tasa fronteriza del 8% ni opción para prospectos de ciudades fronterizas. | Búsqueda de `frontera` y `0.08` | — |
| K8 | — | `[L]` | La conversión de unidades vive solo en `packages/pricing/src/uom.ts`, con redondeo de empaques hacia arriba y fórmula visible. El caso metros contra rollo está protegido. | `uom.ts:86-158` | — |

### 4.L Frescura de cobre a 48 h y reloj

| ID | Prio | Evid. | Hallazgo | Dónde | Top 10 |
| --- | --- | --- | --- | --- | --- |
| L1 | P1 | `[V]` | El reloj del sandbox está fijo en 2026-12-20 12:00. | `src/lib/types.ts:18`, `src/lib/pricing-bridge.ts:26-36` | 10 |
| L2 | P1 | `[V]` | La vigencia sale del reloj fijo; la emisión del PDF, del reloj real. | `pricing-bridge.ts:118-121`, `render-quote-pdf.ts:43` | 10 |
| L3 | P2 | `[L]` | "Cobre vigente · 44h restantes" nunca cuenta hacia atrás. | `src/lib/money.ts:128-129` | 10 |
| L4 | P2 | `[L]` | Catálogo importado sin columna de fecha de precio: se usa la hora de importación, que da edad negativa ("70h restantes", más que el TTL) y trata la hora de importación como hora de precio del ERP. | `services/erp-connectors/src/tier1/parser.ts:70,369` | 10 |
| L5 | P1 | `[L]` | Con cobre vencido, "Confirmar precio vigente" solo registra la confirmación y libera el candado. No hay forma de capturar el precio de hoy: se cotiza con el precio viejo. | `app/rfqs/[id]/page.tsx:521-530`, `quote-service.ts:1260-1266` | — |
| L6 | P2 | `[L]` | `src/lib/catalog-import.ts:340` asigna `synced_at: price.price_updated_at`. Raro, pero no sobrescribe `price_updated_at`; el servicio de ingesta los mantiene separados. | `services/erp-connectors/src/ingest/service.ts:406-409` | — |
| L7 | P2 | `[L]` | La pantalla de importación muestra jerga interna: "`price_updated_at` se conserva y nunca se sustituye por `synced_at`". | `app/catalog/import/page.tsx:230-232` | 8 |
| L8 | P2 | `[L]` | Todos los Golden se siembran con `received_at: new Date()`, así que todas las filas muestran el mismo "Recibida hace N h". | `quote-service.ts:674` | 8 |
| L9 | P2 | `[V]` | Folios sembrados con año fijo `COT-2026-`. | `quote-service.ts:760` | 10 |

### 4.M Seguridad eléctrica y sustitutos

Lo que sí está en código, no solo en datos `[L]`:

- Si el RFQ nombra una familia de barras, se descartan candidatos de otra familia (`match.ts:398-404`).
- La ruta de equivalentes exige `is_verified && mount_compatible` y además `isMountCompatibleFamily` (`match.ts:189-200,234-240`).
- El cambio manual bloquea pastillas de otra familia con "Montaje físico incompatible (p. ej. Siemens QP no entra en tablero Square D QO)" (`quote-service.ts:1188-1201`) `[V]`.
- El eval exige cero cambios de montaje inseguros (`eval.ts:392`).
- "QO120" sin existencia: se queda en QO120 y sale en rojo por existencia cero; no hay cambio automático.

| ID | Prio | Evid. | Hallazgo | Dónde | Top 10 |
| --- | --- | --- | --- | --- | --- |
| M1 | P1 | `[D]` | Pedido sin marca ni serie ("pastilla 1x20"): califican QO, QOB, QP, SH200 y BR; desempata la existencia y el ganador sale como `EXACT`, posiblemente verde. | `match.ts:478-483` | 9 |
| M2 | P1 | `[D]` | Marcas desconocidas para el parser: BR solo se reconoce si también aparece "Eaton"; sin alias para Cutler-Hammer ni Bticino. La marca pedida se descarta en silencio. | `slang.ts:20-31,164` | 6 |
| M3 | P2 | `[D]` | Otra marca etiquetada `EXACT` cuando la marca pedida no está entre los 8 mejores candidatos o no hay equivalente verificado. | `match.ts:181-202` | 9 |
| M4 | P1 | `[V]`/`[D]` | El candado de cambio manual compara contra el SKU actual, no contra la familia pedida. Sin SKU en la partida no corre; un cambio en dos pasos lo evade. | `quote-service.ts:1188` | 9 |
| M5 | P1 | `[L]` | Las selecciones manuales del buscador (`match_type: "MANUAL"`) no exigen el aviso NOM, que solo se pide para `EQUIVALENT`. | `app/rfqs/[id]/page.tsx:724`, `approval-gates.ts:33-35` | 9 |
| M6 | P2 | `[L]` | `findEquivalentMeta` devuelve la primera fila que contenga el SKU en cualquiera de los lados, sin importar el par pedido: puede mostrar una nota de compatibilidad equivocada. | `quote-service.ts:219-223` | 9 |
| M7 | P2 | `[L]` | Los datos de equivalencias exageran la verificación: todas las filas `is_verified: true`; contactores de otra marca marcados "DROP_IN" sin compartir huella; LPN-RK y A6D emparejados solo por el error de voltaje de I4. | `packages/sandbox/src/equivalents.ts:100-104,113-114,214` | 7 |
| M8 | — | `[L]` | Sin afirmaciones de cumplimiento: cada aparición de NOM, "cumple", "garantiz", "certificad" o "equivalente" es un descargo. "Paridad NOM-063-SCFI" es la norma correcta de conductores. | Búsqueda en `app/`, `src/`, `packages/`, `services/` | — |

### 4.N Jerga y extracción

Cubierto `[L]`: pastilla, pastiya, centro de carga, poliducto, poliduto, apagador, contacto, tubo conduit pared delgada y gruesa, rollo, carrete, tramo, pza, pzas, piezas, mts, metros, 1x20, uso rudo (`slang.ts:303-322,338-345`).

| ID | Prio | Evid. | Hallazgo | Dónde | Top 10 |
| --- | --- | --- | --- | --- | --- |
| N1 | P1 | `[D]` | "3 rollos de 100 m" → cotiza 1 rollo. | `slang.ts:339` | 6 |
| N2 | P1 | `[D]` | "cable del 12" → rojo, sin coincidencia. | `slang.ts:95-98`, `match.ts:269` | 6 |
| N3 | P1 | `[D]` | "2 cajas de cable 12" → rojo: `CAJAS` mapea a `CJA10`, sin factor para metros. | `slang.ts:343`, `uom.ts:186-195` | 6 |
| N4 | P1 | `[D]` | "50 mt" → rojo: `MT` no está en el patrón de metros y se lee como piezas. | `slang.ts:339,350-359` | 6 |
| N5 | P1 | `[D]` | "centro de carga QO 8 espacios" → tratado como pastilla sin amperaje. | `slang.ts:306,310` | 6 |
| N6 | P2 | `[D]` | Sin alias: "alambre" (se mapea en silencio a THW cableado), THHW-LS, "tubo de media", "chalupa". "caja chalupa" probablemente cae en un SKU de relleno. | `slang.ts` | 6 |
| N7 | P2 | `[L]` | Productos ausentes del catálogo: cinta de aislar, clavijas, socket, focos, varilla de tierra, interruptor de seguridad. | `catalog.ts` | 7 |
| N8 | — | `[L]` | Ningún LLM se llama en runtime. Sin riesgo de clave de API ni de timeout de modelo. Cantidades y unidades salen de regex deterministas. | Búsqueda de `openai`, `anthropic`, `xai`, `grok` y claves de API | — |

### 4.O Golden RFQs y eval

Cobertura `[L]`: 20 de WhatsApp, 20 de Excel (incluye multihoja y uno de 100 partidas), 3 de CSV (UTF-8, Latin-1, tabulador) y 16 trampas. Mínimos: 55 RFQs, 60 SKUs únicos y las 9 categorías (`golden.ts:686-711`).

Umbrales `[L]` (`eval.ts:385-398`): recuperación de partidas 98.5%, top-1 85%, top-3 95%, equivalentes válidos 92%, cero errores de unidad, cero cambios inseguros, precisión del semáforo 100%, latencia 12 s (WhatsApp de 10 partidas) y 45 s (Excel de 100).

| ID | Prio | Evid. | Hallazgo | Dónde | Top 10 |
| --- | --- | --- | --- | --- | --- |
| O1 | P2 | `[L]` | Los semáforos y banderas esperados los produce el mismo `priceLine` que se evalúa: esa parte del chequeo es circular. | `golden.ts:604-629` | — |
| O2 | P2 | `[L]` | Las partidas que se espera queden sin coincidencia cuentan como aciertos top-1 y top-3, lo que infla la precisión. | `eval.ts:226-229` | — |
| O3 | P1 | `[L]` | Sin cobertura: las frases de N1 a N6, pastilla sin marca, RFQ en foto o PDF, varios compradores, familias con moneda mixta. | `golden.ts` | 6 |

### 4.P Redacción en español y textos visibles

| ID | Prio | Evid. | Hallazgo | Dónde | Top 10 |
| --- | --- | --- | --- | --- | --- |
| P1 | P1 | `[V]` | Títulos de prueba como nombre de obra, también en el texto de WhatsApp para el cliente. | `quote-service.ts:755-756`, `whatsapp-summary.ts:34,45` | 8 |
| P2 | P2 | `[L]` | Títulos sin acento: "Canalizacion obra negra", "Iluminacion y gabinetes", "BOM Excel tuberia EMT". | `golden.ts:132-287` | 8 |
| P3 | P1 | `[L]` | Enums crudos: segmento `INDUSTRIAL_MRO` (pantalla y PDF), estado `APPROVED`, "Fuente original · TEXT/EXCEL", sucursal `CDMX_VALLEJO`. | `app/rfqs/[id]/page.tsx:218,295,473`, `quote-document.tsx:66`, `preview/page.tsx:87` | 8 |
| P4 | P2 | `[L]` | Enums dentro de mensajes de error: "Exportar requiere cotización APPROVED", "requiere approved_by_user_id", "El tenant B no puede crear RFQs del sandbox". | `quote-service.ts:932,1523,1526`, `engine.ts:348,354` | 8 |
| P5 | P1 | `[V]` | Inglés y jerga de desarrollo: "Sin match", "Top-3", "Top-1:", "UoM", "Cargando workspace…", "Volver al workspace", "Golden RFQ Sandbox", "Cargar Golden RFQ", "Cliente predeterminado del sandbox", "Preset … · tenant", "Revisión Traffic-Light", "RFQs paralelas", "El RFC es metadato comercial". | `app/page.tsx:46,164,283,300`, `app/rfqs/[id]/page.tsx:194,347,399,463,466,654,664`, `app/layout.tsx:9`, `app/catalog/import/page.tsx:109,159,229`, `app/clientes/page.tsx:61`, `app/clientes/[id]/page.tsx:81` | 8 |
| P6 | P2 | `[V]` | "Cmd+Enter" es un atajo de Mac; el público usa Windows. | `app/rfqs/[id]/page.tsx:237` | 8 |
| P7 | P2 | `[L]` | Redundancia: "Lectura de solo lectura". | `app/catalog/import/page.tsx:229` | 8 |
| P8 | P2 | `[V]` | La fórmula de conversión ("250 M ÷ 100 M/RLL100 = 2.5 → 3 RLL100") y los códigos `RLL100` y `TRM3M` salen en el PDF del cliente. | `quote-document.tsx:99` | 8 |
| P9 | P2 | `[L]` | Encabezados sin acento en el PDF de respaldo: "Emision", "Codigo". | `src/lib/pdf/simple-pdf.ts:60,65` | 8 |
| P10 | — | `[L]` | Textos honestos: "Pégalo en WhatsApp; no se envía automáticamente"; el panel de ERP aclara que no escribe en el ERP ni timbra CFDI. No se encontró español de España. | `app/rfqs/[id]/page.tsx:262`, `erp-order-panel.tsx:106-107` | — |

### 4.Q Validación de API, errores y logging

| Ruta | Validación | Formato de error |
| --- | --- | --- |
| `GET/POST /api/rfqs` | Zod | Sobre en español |
| `GET/POST /api/customers` | Zod | Sobre en español |
| `PATCH /api/rfqs/[id]/lines/[lineId]` | Zod `.strict()` | En español; `request.json()` sin envolver → JSON malformado da 500 |
| `POST …/approve`, `…/bulk-approve-green`, `…/reprice` | **Sin Zod**; solo `typeof` | Parcial; JSON malformado o nulo da 500 "Error interno" |
| `POST …/export/erp` | **Sin Zod**; `parseErpOrderFormat` | En español |
| `POST …/export/pdf`, `…/won` | Sin cuerpo; solo `Idempotency-Key` | En español |
| `GET /api/rfqs/[id]`, `GET /api/customers/[id]` | Solo parámetro de ruta | En español |
| `GET /api/catalog/search` | **Sin Zod** sobre `q` | — |
| `POST /api/catalog/import/preview`, `/commit` | Multipart, extensión y tamaño; sin Zod | En español |
| `GET /api/catalog/import/template`, `/api/sandbox/golden`, `/api/session` | No requiere | — |
| `POST /api/webhooks/email/inbound` | Stub 501 en `main` (lo resuelve PR #16) | En español |

| ID | Prio | Evid. | Hallazgo | Dónde | Top 10 |
| --- | --- | --- | --- | --- | --- |
| Q1 | P2 | `[L]` | Tres rutas de escritura sin Zod, contra la regla de `AGENTS.md`. | `approve`, `bulk-approve-green`, `reprice` | menor |
| Q2 | P1 | `[V]` | Errores de plataforma no JSON (401 de identidad, 413, 504) se muestran como "Error NNN". | `src/lib/api-client.ts:11` | 1 |
| Q3 | P1 | `[L]` | Cero logs en runtime en `app/`, `src/` y los servicios. Cumple la regla de no registrar datos sensibles, pero deja sin diagnóstico los 500 en Vercel. | Búsqueda de `console.*` | 2 |
| Q4 | P2 | `[L]` | Los caminos `VALIDATION_ERROR` también reenvían `error.message` interno. | `quote-service.ts:1150-1152` | — |
| Q5 | — | `[L]` | Nunca se devuelven trazas de pila. | `src/lib/http.ts:38-41` | — |

### 4.R Configuración, despliegue y deriva documental

| ID | Prio | Evid. | Hallazgo | Dónde | Top 10 |
| --- | --- | --- | --- | --- | --- |
| R1 | P1 | `[V]` | `AGENTS.md`, el lint, las reglas de Cursor y el backlog nombran `https://voltquote.apps.grok.bot` como app en vivo. La URL real de Vercel no aparece. | `AGENTS.md:5,24,146`, `scripts/check-agents-md.mjs:32`, `.cursor/rules/agents-md-always.mdc:13`, `roadmap/BACKLOG.json:6,434,787` | 3 |
| R2 | P2 | `[V]` | `.env.example` no menciona `CURSOR_APP_ID`, el puerto del pooler ni `sslmode`. | `.env.example` | 3 |
| R3 | P2 | `[L]` | `README.md:115` dice que el BFF usa un repositorio en memoria; no menciona Vercel, Supabase ni que `DATABASE_URL` activa Postgres. | `README.md` | 3 |
| R4 | P2 | `[V]` | `PLAN.md` no existe en `origin/main`. | Árbol de `origin/main` | — |
| R5 | P2 | `[V]` | `vercel.json` es solo `{"framework":"nextjs"}`. | `vercel.json` | 2 |
| R6 | P2 | `[L]` | `tests/dev-board.test.ts` no tiene runner: ningún workspace ni config lo incluye. | `tests/dev-board.test.ts` | 3 |
| R7 | P2 | `[L]` | `005_audit_actor_id.sql:1` menciona "hosted Grok Build sessions". | Migración 005 | 3 |

### 4.S Cobertura de tests frente a los flujos de la demo

| Flujo | Estado | Evidencia |
| --- | --- | --- |
| (a) Primera carga con base vacía | **Parcial** | Siembra sobre almacén en archivo en el E2E de bandeja. Postgres con 0 filas: sin cobertura. |
| (b) Visitante anónimo con auth de producción | **Sin cobertura** (y fallaría) | — |
| (c) Texto pegado → partidas | Cubierto | E2E "creates a text RFQ and opens the workspace" |
| (d) Carga de CSV | **Parcial** | Parser en `matching.test`; en web solo el caso negativo sin encabezado. |
| (e) Carga de XLSX | **Parcial** | `matching.test` multihoja; ruta de carga solo en negativo. |
| (f) Carga de PDF | **Sin cobertura** | Solo produce la partida falsa. |
| (g) Edición de cantidad y unidad con totales | Parcial | Vitest `e2e-defects` y `bff-pricing`. Sin E2E de interfaz. |
| (h) Revisión por excepciones | Parcial | E2E "defaults to exception-only review…". `bulk-approve-green` y `reprice`: sin tests. |
| (i) Piso de margen y PIN | Cubierto en unidad, parcial en interfaz | Bloqueo a 5 fallos y auditoría del override; E2E solo con PIN incorrecto → 429. |
| (j) PDF válido y no vacío | Cubierto | E2E (`%PDF`, más de 500 bytes) |
| (k) Exportación a ERP | Parcial | Vitest `erp-order-export`. Sin E2E del panel. |
| (l) Copia para WhatsApp | Cubierto | Los dos specs de E2E |
| (m) `/clientes` | Parcial | `/clientes/[id]` en E2E; la página índice nunca se visita. |
| (n) RFQs paralelos de varios compradores | Cubierto | Spec multi-buyer y vitest `customers-workspace` |
| (o) Cobre vencido | Cubierto en unidad | `approval-gates.test`, `engine.test` |
| (p) Sustituto inseguro bloqueado | Cubierto | `matching.test` E6, `e2e-defects`, `sandbox.test` |
| (q) Errores de base de datos en español | **Sin cobertura** | — |
| (r) Persistencia entre recargas e instancias | Parcial | Solo almacén en archivo. Postgres: nada. |
| (s) Vista móvil | **Sin cobertura** | Solo Desktop Chrome |

Qué corre en un PR `[L]`: "Fast Checks" siempre. "Postgres & RLS" y "Playwright E2E" se filtran por ruta; un PR solo de documentación se salta ambos. Los push a `main` corren todo. **Ningún test ejecuta `store.ts` contra Postgres real**; el job de base de datos solo corre el test de RLS de `sku` como superusuario.

---

## 5. Verificado y correcto

No hace falta volver a revisar:

- `workspace_snapshot` tiene RLS activado y forzado, con política `USING` y `WITH CHECK` por `distributor_id` (`006_workspace_snapshot.sql:12-17`). Las 22 tablas tienen `ENABLE`, `FORCE` y política.
- El contexto de tenant usa `SET LOCAL ROLE` y `set_config(..., true)` dentro de una transacción (`store.ts:147-149`). Es seguro con el pooler en modo transacción y no se filtra entre sesiones.
- La app no depende de una conexión de superusuario para RLS: baja a `voltquote_app` en cada transacción, siempre que el permiso exista.
- El header de identidad no se puede falsificar: RS256 con verificación de audiencia. No hay bandera de bypass. Ninguna página SSR responde 401.
- La comparación del PIN es en tiempo constante, no hay PIN fijo en el código y el bloqueo responde 429 con `Retry-After`.
- El tope de 5 MB se aplica también a cuerpos `chunked` sin `Content-Length`, y los tamaños se revisan otra vez tras parsear.
- No se registran datos personales, PINs, tokens, headers ni `DATABASE_URL`. No se devuelven trazas de pila.
- La exportación a PDF valida la firma `%PDF` y el tamaño, con respaldo en `simple-pdf`. El cliente verifica que el archivo no venga vacío.
- Los cambios de montaje inseguros (QO contra QP, SH200, BR) se bloquean y se prueban en tres niveles cuando el RFQ nombra la serie.
- El cobre vencido exige confirmación explícita y queda en la auditoría. El margen bajo piso exige PIN de supervisor.
- Todo el dinero usa Decimal en `packages/pricing`. El IVA se calcula sobre el subtotal sumado. La interfaz no suma precios.
- Formato `es-MX` con importe en letra y "M.N.".
- Los nombres de archivo se sanean y el recorrido de directorios temporales está protegido (`quote-service.ts:70-84`).
- No hay fuentes de desajuste de hidratación: sin `typeof window`, `localStorage` ni `Math.random` en render; `formatMxn` fija `es-MX`.
- No hay `TODO`, `FIXME`, "próximamente", `alert(`, `console.*` ni `href="#"` en la interfaz. No hay `onClick` vacíos.
- El filtro de rutas de CI cae a la suite completa en push, SHA faltante o error de git.
- Detalles realistas: THW-LS y XHHW-2, NOM-063-SCFI, nomenclatura QO, QOB y QOD, bobinas a 127 V, RFC `XAXX010101000` de público en general, formatos Microsip, CONTPAQi y Aspel, redacción de CFDI 4.0.

---

## 6. Sin verificar y preguntas abiertas

1. Qué ref de Git tiene desplegado Vercel. El comportamiento observado coincide con `main`.
2. Variables de entorno en Vercel: forma y puerto de `DATABASE_URL`, `sslmode`, `VOLTQUOTE_SUPERVISOR_PIN`, `CURSOR_APP_ID`.
3. Versión de Postgres en Supabase y permisos del rol de conexión sobre `voltquote_app`.
4. Si el proyecto usa Fluid Compute y cuál es el timeout efectivo de las funciones.
5. Tamaño real del snapshot y duración real de la primera carga.
6. Directorio raíz del proyecto en Vercel.
7. Qué devuelve el matcher para la partida falsa de PDF.
8. Los fallos de jerga de 4.N y los huecos de candado de 4.M marcados `[D]`.
9. El guion del piso de margen (F6), deducido de la fórmula.
10. El conteo de 1,377 SKUs de relleno, obtenido leyendo el generador.
11. Si el tipo de cambio 20.45 se parece al del día de la demo.

---

## 7. Plan de PRs y colisiones

| PR | Cuándo | Hallazgos | Archivos (propiedad exclusiva) |
| --- | --- | --- | --- |
| **A — Entrada a la demo y paridad Vercel** (`needs-human-review`) | Ya | 1, 3 | `src/lib/viewer-identity.ts`, `src/lib/http.ts`, `src/lib/api-client.ts`, `src/components/actor-identity.tsx`; nuevos `src/lib/demo-session.ts`, `app/api/auth/demo/route.ts`, `app/entrar/page.tsx`, `app/error.tsx`, `app/not-found.tsx`, `playwright.hosted.config.ts`, `tests/e2e/hosted-entry.spec.ts`, `apps/web/test/hosted-auth.test.ts`; `AGENTS.md`, `scripts/check-agents-md.mjs`, `.github/workflows/ci.yml` |
| **B — Datos de demo y matching** (sin frontera sensible) | Ya, en paralelo con A | 6, 7 (catálogo), 8 (datos) | `packages/sandbox/src/{catalog,customers,golden,equivalents}.ts`, `services/ai-matching/src/{slang,extract,match}.ts` y sus tests |
| **C — Persistencia e interfaz de cotización** (`needs-human-review`) | Después de PR #12 y PR #16 | 2, 4, 5, 7 (moneda), 8 (textos y etiquetas), 9, 10 | `src/lib/store.ts`, `src/lib/quote-service.ts`, `src/lib/pricing-bridge.ts`, `src/lib/pin-rate-limit.ts`, `src/lib/upload-limits.ts`, `src/lib/exception-review.ts`, `src/lib/sandbox-data.ts`, `src/lib/pdf/quote-document.tsx`, `app/page.tsx`, `app/rfqs/[id]/page.tsx`, `app/rfqs/[id]/preview/page.tsx`, nuevo `src/lib/labels.ts`, test de `test:db` |

Archivos que tocan los PR abiertos:

- **PR #12:** `src/lib/store.ts`, `src/lib/money.ts`, `app/layout.tsx`, `app/rfqs/[id]/page.tsx`, `app/rfqs/[id]/preview/page.tsx`, `playwright.config.ts`, `package.json`, `packages/schema/**`.
- **PR #16:** `src/lib/quote-service.ts`, `.env.example`, `app/api/webhooks/**`, `src/lib/inbound/**`.

A y B no tocan ninguno de esos archivos. Dentro de C, el orden de commits es 2 → 4 → 10 → 5 → 9 → 7 → 8.

Antes de cada PR, la lista de `AGENTS.md`: `npm run typecheck`, `npm test`, `npm run lint:migrations`, `npm run lint:agents`, `npm run eval`, `npm run test:e2e`, `npm run roadmap:check`.

---

## 8. Runbook pre-demo

**Comprobaciones operativas, sin código**

1. En Vercel: confirmar `DATABASE_URL` (pooler de Supabase, puerto 6543, con `sslmode`), `VOLTQUOTE_SUPERVISOR_PIN` y, tras el PR A, las variables de la sesión de demo.
2. En Supabase: `SELECT pg_has_role(current_user, 'voltquote_app', 'SET');` y `SELECT count(*) FROM workspace_snapshot;`.
3. Tras desplegar A y C: `curl -i https://voltquote-hazel.vercel.app/api/session` debe dar 401 con sobre en español sin cookie y 200 con sesión.
4. `VOLTQUOTE_E2E_URL=https://voltquote-hazel.vercel.app npm run test:e2e` como prueba de humo.

**Ensayo completo el día anterior, en el despliegue real**

1. Entrar a la demo.
2. Abrir la bandeja ya sembrada (precalentar antes de que llegue el prospecto).
3. Pegar un RFQ propio en lenguaje de mostrador.
4. Subir un CSV y un XLSX.
5. Usar el cliente de precio especial para disparar el piso de margen y autorizar con el PIN.
6. Aprobar, descargar el PDF y revisar emisión contra vigencia.
7. Copiar el resumen de WhatsApp y leer la línea de obra.
8. Abrir `/clientes`.

---

## Anexo: evidencia de la prueba en vivo

Dos peticiones `GET` de solo lectura el 2026-12-20. No se llamó a `/api/rfqs` ni a `/api/customers` para no disparar la siembra.

```
GET https://voltquote-hazel.vercel.app/api/session
status=401 type=application/json
{"error":"unauthorized","reason":"missing_header"}

GET https://voltquote-hazel.vercel.app/
status=200 type=text/html; charset=utf-8
<!DOCTYPE html><html lang="es-MX">…
```
