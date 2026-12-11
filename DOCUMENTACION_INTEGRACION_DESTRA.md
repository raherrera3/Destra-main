# Documentación Técnica de Integración — Campañas DESTRA (Google Ads → Landings → GTM/GA4/Ads + CRM Spreadit)

> **Estado:** Implementación completa en repositorio lista para desplegar y conectar al endpoint definitivo del CRM de Spreadit mediante variables de entorno.  
> **Última verificación automatizada:** `node --test tests/contact.test.cjs` (25/25 pruebas superadas) y `pnpm typecheck` (0 errores).

---

## 1. Arquitectura del flujo completo

```text
[Google Ads (?utm_* & gclid/gbraid/wbraid)]
        │
        ▼
[3 Landings DESTRA (Next.js App Router)]
  • /es/diagnostico-gratuito          (landing_id: "diagnostico-gratuito")
  • /es/partner-ia                    (landing_id: "partner-ia")
  • /es/plataformas-sistemas-a-medida (landing_id: "plataformas-sistemas-a-medida")
        │
        ├──► 1) Captura de atribución (`lib/attribution.ts`)
        │       • Guarda UTM + gclid/gbraid/wbraid + referrer + landing_url en sessionStorage
        │       • Cookie first-party `destra_attribution` (30 días) si `destra-cookie-consent-v2 === "accepted"`
        │       • Nunca sobrescribe una atribución previa de campaña con visitas directas
        │
        ├──► 2) Analítica limpia en `window.dataLayer` (`lib/analytics.ts`)
        │       • `contact_form_open` (apertura de modal)
        │       • `form_start` (1 sola vez por sesión y formulario al empezar a rellenar)
        │       • `click_email` / `click_phone` (enlaces mailto:/tel: de footer y fallbacks)
        │       • `click_whatsapp` / `book_meeting` (helpers listos + `appendAttributionToUrl`)
        │       • `generate_lead` (SOLO tras HTTP 200 de `/api/contact`, sin PII)
        │              │
        │              ├──► GTM-K6MZDLPT → GA4 (G-H4GHGCQZTE)
        │              └──► GTM-PCFLL3MK → Google Ads (AW-18520959477) [evita doble conteo]
        │
        └──► 3) Envío de formulario (`POST /api/contact` — `app/api/contact/route.ts`)
                • Validación Zod (`contactSchema.ts`) + Honeypot + Timing + Rate limit (5 req / 10 min / IP)
                • Verificación Cloudflare Turnstile (server-side)
                • Antiduplicados en servidor (TTL 10 min por `idempotency_key` y `email + phone` normalizados)
                │
                ├──► CRM Spreadit (`CRM_WEBHOOK_URL`, auth en servidor + `Idempotency-Key` + 1 reintento 5xx/red)
                └──► Resend (`api.resend.com/emails`) con TODOS los campos de atribución como respaldo
                       └─ Si CRM falla y Resend funciona → HTTP 200 (`crmSynced: false`) + asunto `[REVISAR CRM]`
                       └─ Si fallan CRM y Resend → HTTP 500 (`delivery_failed`) y NO se dispara `generate_lead`
```

---

## 2. Herramientas que intervienen y dónde se almacena cada dato

| Herramienta / Capa | Archivo / ID | Qué almacena o procesa | Reglas de privacidad y persistencia |
| :--- | :--- | :--- | :--- |
| **Atribución en navegador** | `lib/attribution.ts` | `landing_id`, `landing_url`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`, `gclid`, `gbraid`, `wbraid`, `referrer`, `captured_at` | Siempre en `sessionStorage` (`destra-attribution-v1`). La cookie `destra_attribution` (30 días, `SameSite=Lax`) solo se escribe si `destra-cookie-consent-v2 === "accepted"`. |
| **Consent Mode v2** | `components/site/CookieConsent.tsx` y `app/[lang]/layout.tsx` | Preferencia `"accepted"` / `"rejected"` en `localStorage` (`destra-cookie-consent-v2`) | Por defecto `denied` (`ads_data_redaction: true`). Al aceptar o rechazar, actualiza `gtag("consent", "update", ...)` y sincroniza/limpia la cookie de atribución. |
| **Google Tag Manager** | `GTM-K6MZDLPT` y `GTM-PCFLL3MK` | Recibe eventos en `window.dataLayer` | `GTM-K6MZDLPT` envía eventos a GA4; `GTM-PCFLL3MK` gestiona conversiones de Google Ads escuchando `generate_lead`. |
| **API de Contacto (Backend)** | `app/api/contact/route.ts` | Validación, normalización, deduplicación en memoria (TTL 10 min), envío a CRM y respaldo en Resend | Los secretos (`RESEND_API_KEY`, `TURNSTILE_SECRET_KEY`, `CRM_AUTH_TOKEN`) solo existen en el servidor. Nunca pasan al cliente. |
| **Resend (Email de respaldo)** | `api.resend.com/emails` → `CONTACT_TO_EMAIL` | Copia íntegra del contacto + todos los UTM/GCLID/`landing_id`/`idempotency_key` + estado CRM | Si el CRM configurado falla, añade el prefijo `[REVISAR CRM]` en el asunto y un aviso crítico en el cuerpo para evitar pérdidas silenciosas. |
| **CRM de Spreadit** | `CRM_WEBHOOK_URL` (configurable) | Ficha del lead normalizada + atribución completa + `idempotency_key` | Autenticación en servidor (`CRM_AUTH_HEADER` + `CRM_AUTH_TOKEN`). Recibe cabecera `Idempotency-Key` y campo `idempotency_key` en JSON. |

---

## 3. Qué información queda en Google Ads vs. GA4 vs. CRM de Spreadit

| Dato / Métrica | Google Ads (`AW-18520959477`) | GA4 (`G-H4GHGCQZTE`) | CRM Spreadit (`buildCrmPayload`) | Resend (Correo respaldo) |
| :--- | :---: | :---: | :---: | :---: |
| **Datos personales (Nombre, Email, Empresa, Teléfono, Contexto, Necesidad)** | ❌ No (PII prohibida) | ❌ No (PII prohibida) | ✅ Sí (normalizados) | ✅ Sí |
| **Clic de anuncio (`gclid` / `gbraid` / `wbraid`)** | ✅ Nativo + conversión | ✅ En parámetro del evento | ✅ Sí (`gclid`, `gbraid`, `wbraid`) | ✅ Sí |
| **Parámetros UTM (`source`, `medium`, `campaign`, `term`, `content`)** | ✅ Vinculado a campaña/anuncio | ✅ Sí (sesión y evento) | ✅ Sí | ✅ Sí |
| **Identificador de landing (`landing_id`) y URL inicial (`landing_url`)** | ⚠️ URL final de campaña | ✅ Sí (`landing_id`, `form_location`) | ✅ Sí (`landing_id`, `landing_url`) | ✅ Sí (`Landing ID`, `Landing URL inicial`) |
| **`form_start` (inicio de formulario, 1/sesión)** | ⚠️ Opcional como secundaria | ✅ Sí | ❌ No aplica | ❌ No aplica |
| **`generate_lead` (envío válido 200)** | ✅ Conversión vía `GTM-PCFLL3MK` | ✅ Sí (evento clave + `crm_synced`) | ✅ Ficha creada (`submitted_at`) | ✅ Correo enviado |
| **`click_email` / `click_phone` / `click_whatsapp` / `book_meeting`** | ⚠️ Opcional si se configura | ✅ Sí | ❌ No (interacción previa) | ❌ No |
| **`idempotency_key` (antiduplicado)** | ❌ No | ❌ No | ✅ Sí (cabecera + body JSON) | ✅ Sí |

> **Nota sobre doble conteo en Google Ads:** El disparo directo por `gtag("event", "conversion", ...)` en `lib/analytics.ts` está desactivado por defecto (`NEXT_PUBLIC_ENABLE_DIRECT_ADS_CONVERSION !== "true"`) para que el contenedor `GTM-PCFLL3MK` sea la única fuente que dispare la conversión de Google Ads al escuchar `generate_lead`.

---

## 4. Configuración de variables de entorno y adaptación del esquema CRM

### Variables en `.env.local` / entorno de despliegue

En **Destra-main**:
```env
# Obligatorias (si falta alguna, /api/contact responde 503)
RESEND_API_KEY=
CONTACT_FROM_EMAIL=
CONTACT_TO_EMAIL=contacto@destra.es
TURNSTILE_SECRET_KEY=
NEXT_PUBLIC_TURNSTILE_SITE_KEY=

# Analítica (opcional)
NEXT_PUBLIC_GOOGLE_ADS_LEAD_LABEL=
NEXT_PUBLIC_ENABLE_DIRECT_ADS_CONVERSION=false

# CRM de Spreadit (leads-eres-v2-main → POST /api/webhook)
CRM_WEBHOOK_URL=https://<dominio-del-crm>/api/webhook
CRM_AUTH_HEADER=X-Webhook-Secret
CRM_AUTH_TOKEN=<mismo-valor-que-WEBHOOK_SECRET>
CRM_TIMEOUT_MS=5000
```

En **leads-eres-v2-main**:
```env
# Secreto compartido para proteger POST /api/webhook
WEBHOOK_SECRET=<secreto-aleatorio-largo>
```
Y aplicar la migración de base de datos antes de desplegar:
```bash
npx prisma migrate deploy
# (o npx prisma db push si no usan historial de migraciones)
```

### Mapeo exacto entre `Destra-main` (`lib/crm.ts`) y `leads-eres-v2-main` (`POST /api/webhook`)
Toda la estructura enviada al CRM está centralizada en `buildCrmPayload(lead)` dentro de `lib/crm.ts` y validada contra `leadWebhookSchema` (`leads-eres-v2-main/lib/validations.ts`). Actualmente envía:

```json
{
  "name": "TEST Destra L1",
  "company": "TEST Company L1",
  "email": "test.destra.l1@spreadit.es",
  "phone": "+34 600 000 001",
  "inquiryText": "[Necesidades: Aún no lo tiene claro]\n\n...",
  "captureDate": "2026-12-07T16:15:00.000Z",
  "interestCountry": "España",
  "originCountry": "España",
  "contactType": "Corporativo",
  "source": "SEM",
  "evaluation": "Pendiente",
  "status": "NEW",
  "delegation": "Destra",
  "leadOrigin": "Google Ads",
  "gclid": "TEST_GCLID_001",
  "gbraid": "",
  "wbraid": "",
  "utmSource": "google",
  "utmMedium": "cpc",
  "utmCampaign": "TEST_DESTRA_L1",
  "utmTerm": "test",
  "utmContent": "",
  "pageUrl": "https://www.destra.es/es/diagnostico-gratuito?utm_source=google&utm_medium=cpc&utm_campaign=TEST_DESTRA_L1&utm_term=test&gclid=TEST_GCLID_001",
  "pagePath": "/es/diagnostico-gratuito",
  "referrer": "https://www.google.com/",
  "landingId": "diagnostico-gratuito",
  "idempotencyKey": "00000000-0000-4000-8000-000000000001"
}
```

Si en el futuro cambia alguna columna del CRM, solo hay que ajustar `buildCrmPayload` en `lib/crm.ts` sin tocar ningún formulario ni componente cliente.

### Política de antiduplicados y manejo de errores
1. **Capa Frontend (`ContactExperience.tsx`)**:
   - Bloqueo del botón (`isSubmitting`) + guarda síncrona `submittingRef` para impedir dobles clics en el mismo tick.
   - Generación de un UUID `idempotencyKey` por intento de envío (solo se renueva tras una respuesta `200` exitosa).
2. **Capa Backend (`app/api/contact/route.ts`)**:
   - Normalización previa: `trim()` en textos, `email` en minúsculas, `phone` con espacios colapsados y clave telefónica de dígitos (`+34600000001`).
   - Deduplicación en memoria (TTL de 10 minutos, máximo 10.000 entradas) por `idempotency_key` **y** por par normalizado `email + phone`. Si llega un reintento o doble envío, responde `200` con `{ success: true, id, crmSynced, deduplicated: true }` sin duplicar registros en el CRM ni correos en Resend.
   - El CRM recibe siempre la cabecera `Idempotency-Key` y el campo `idempotency_key` para deduplicación persistente (recomendado implementar `ON CONFLICT (idempotency_key) DO NOTHING` / `UPSERT` por `email` en el receptor del CRM).
3. **Resiliencia ante fallos**:
   - El envío al CRM incluye `1 reintento` automático ante fallo de red o HTTP `>= 500` dentro de `CRM_TIMEOUT_MS` (por defecto `5000 ms`).
   - **CRM falla + Resend OK**: devuelve `200` con `crmSynced: false`, registra log estructurado crítico (`event: "crm_delivery_failed"`, sin tokens) y envía el correo con asunto `[REVISAR CRM] ...` y banner de aviso.
   - **CRM falla + Resend falla**: devuelve HTTP `500` (`{ code: "delivery_failed" }`), muestra mensaje de error claro al usuario con fallback `mailto:contacto@destra.es` (trackeado como `click_email`) y **no** dispara `generate_lead`.

---

## 5. Guía paso a paso para consultar contactos y filtrar por landing y campaña

### En el CRM de Spreadit (`leads-eres-v2-main`)
1. Inicia sesión en el panel `/dashboard` y abre el filtro **Delegation** → selecciona **`Destra`** (añadido en `app/dashboard/page.tsx`) para aislar los leads de las campañas de DESTRA.
2. En el detalle de cada lead (`/dashboard/leads/[id]`) o en `GET /api/leads`, quedan disponibles `landingId`, `utmCampaign`, `utmSource`, `utmMedium`, `utmTerm`, `utmContent`, `gclid`, `pageUrl`, `pagePath` e `idempotencyKey`.
3. **Filtrar por landing** (`landingId` / `pagePath`):
   - Diagnóstico gratuito: `landingId = "diagnostico-gratuito"` (`pagePath = "/es/diagnostico-gratuito"`)
   - Partner de IA: `landingId = "partner-ia"` (`pagePath = "/es/partner-ia"`)
   - Plataformas y sistemas a medida: `landingId = "plataformas-sistemas-a-medida"` (`pagePath = "/es/plataformas-sistemas-a-medida"`)
4. **Filtrar por campaña de Google Ads**:
   - Filtra por `source = "SEM"` (y `utmSource = "google"`, `utmMedium = "cpc"`), agrupando por `utmCampaign` (y verifica que `gclid` esté informado para atribución offline/importación de conversiones).
5. **Excluir o localizar pruebas QA**: filtra por `utmCampaign` que empiece por `TEST_` o email `@spreadit.es` / `@destra.es` (`TEST QA`).

### En GA4 (`G-H4GHGCQZTE`)
1. Ve a **Informes → Interacción → Eventos** o **Explorar** y filtra por el evento `generate_lead`.
2. Añade como dimensiones personalizadas (registradas en GA4 a partir de los parámetros del evento): `landing_id`, `form_id`, `crm_synced`, `utm_campaign`, `utm_source`, `utm_medium`, `gclid`.
3. Para medir micro-conversiones y fugas: compara `contact_form_open` → `form_start` → `generate_lead`, además de `click_email` y `click_phone`.

### En la bandeja de respaldo (`contacto@destra.es` / Resend)
1. Busca el asunto `[REVISAR CRM]` para localizar de inmediato cualquier lead que no haya podido sincronizarse con el CRM y requiera alta manual.
2. Cada correo incluye el bloque `--- Atribución y trazabilidad ---` con `Landing ID`, `UTM *`, `GCLID`, `Idempotency Key` y `Estado CRM`.

---

## 6. Evidencia y resultados de las pruebas `TEST`

### A. Pruebas automatizadas ejecutadas en repositorio (`tests/contact.test.cjs`)

Comando ejecutado:
```bash
node --test tests/contact.test.cjs
```
Resultado: **25/25 pruebas superadas** (`0` fallos), verificando:

| Caso de prueba | Escenario verificado | Resultado |
| :--- | :--- | :--- |
| **Persistencia de atribución** | Carga de `?utm_source=google&utm_medium=cpc&utm_campaign=TEST_DESTRA_L1&utm_term=test&gclid=TEST_GCLID_001` en L1 sin consentimiento (solo `sessionStorage`), aceptación posterior de cookies (escritura de cookie 30 días `destra_attribution`), recarga/navegación directa posterior en L2 sin sobrescribir `utm_*`/`gclid` y propagación en URLs externas (`appendAttributionToUrl`). | ✅ OK |
| **Eventos `dataLayer` y no duplicación** | Emisión única de `form_start` por sesión/formulario; `generate_lead` como objeto plano con `landing_id`, `form_id`, `crm_synced`, `utm_*`, `gclid`; supresión por defecto de `gtag("event", "conversion")` para evitar doble conteo con `GTM-PCFLL3MK`; eventos `click_email`, `click_phone`, `click_whatsapp`, `book_meeting`. | ✅ OK |
| **Simulación TEST L1, L2 y L3 → CRM + Resend** | Envíos simulados `TEST Destra L1/L2/L3` (`test.destra.l[1|2|3]@spreadit.es`) sobre `/es/diagnostico-gratuito`, `/es/partner-ia` y `/es/plataformas-sistemas-a-medida` con `TEST_DESTRA_L[1|2|3]` y `TEST_GCLID_00[1|2|3]` recibidos íntegros y normalizados en CRM mockeado + Resend (`200`, `crmSynced: true`). | ✅ OK |
| **Antiduplicado doble capa** | Segundo envío inmediato para L1 con email en mayúsculas/espacios (` TEST.DESTRA.L1@SPREADIT.ES `) y teléfono sin espacios (`+34600000001`): devuelve `200` con `deduplicated: true` y **0 llamadas adicionales** al CRM ni a Resend. | ✅ OK |
| **Reintento y respaldo si CRM cae** | Reintento automático ante `503` del CRM; si el CRM sigue caído pero Resend responde `200`, devuelve `200` (`crmSynced: false`), registra log crítico sin `CRM_AUTH_TOKEN` y marca el asunto con `[REVISAR CRM]`; si fallan ambos, devuelve `500`. | ✅ OK |

### B. Checklist para validación `TEST` en producción (al enchufar `CRM_WEBHOOK_URL`)

Una vez desplegadas las variables del CRM de Spreadit en producción (`www.destra.es`) y corregida la estabilidad del servidor ante los errores intermitentes `500/502/520` observados previamente, ejecutar estas 3 pruebas en navegador real (completando Turnstile):

| Prueba | URL de prueba | Datos TEST | Verificaciones pendientes tras enchufar CRM |
| :--- | :--- | :--- | :--- |
| **TEST L1** | `https://www.destra.es/es/diagnostico-gratuito?utm_source=google&utm_medium=cpc&utm_campaign=TEST_DESTRA_L1&utm_term=test&gclid=TEST_GCLID_001` | `TEST Destra L1` · `test.destra.l1@spreadit.es` · `+34 600 000 001` | [ ] Persistencia tras recarga · [ ] `dataLayer` (`form_start` + `generate_lead`) · [ ] Ficha en CRM + Resend · [ ] Doble envío bloqueado (`deduplicated: true`) |
| **TEST L2** | `https://www.destra.es/es/partner-ia?utm_source=google&utm_medium=cpc&utm_campaign=TEST_DESTRA_L2&utm_term=test&gclid=TEST_GCLID_002` | `TEST Destra L2` · `test.destra.l2@spreadit.es` · `+34 600 000 002` | [ ] Persistencia tras recarga · [ ] `dataLayer` (`form_start` + `generate_lead`) · [ ] Ficha en CRM + Resend · [ ] Doble envío bloqueado (`deduplicated: true`) |
| **TEST L3** | `https://www.destra.es/es/plataformas-sistemas-a-medida?utm_source=google&utm_medium=cpc&utm_campaign=TEST_DESTRA_L3&utm_term=test&gclid=TEST_GCLID_003` | `TEST Destra L3` · `test.destra.l3@spreadit.es` · `+34 600 000 003` | [ ] Persistencia tras recarga · [ ] `dataLayer` (`form_start` + `generate_lead`) · [ ] Ficha en CRM + Resend · [ ] Doble envío bloqueado (`deduplicated: true`) |
