# Destra Web

Web corporativa de Destra construida con Next.js App Router.

## Desarrollo local

```bash
pnpm install
pnpm dev
```

La aplicación queda disponible en `http://localhost:3000`.

## Comprobaciones

```bash
pnpm typecheck
pnpm lint
pnpm build
```

## Variables de entorno

Copia `.env.example` a `.env.local` y configura:

- `RESEND_API_KEY`: clave de Resend utilizada para enviar el correo.
- `CONTACT_FROM_EMAIL`: remitente válido; puede usar el formato `Destra <correo@dominio>`.
- `CONTACT_TO_EMAIL`: dirección que recibe las solicitudes.
- `TURNSTILE_SECRET_KEY`: clave privada para verificar Cloudflare Turnstile en el servidor.
- `NEXT_PUBLIC_TURNSTILE_SITE_KEY`: clave pública que carga el widget de Turnstile.
- `CRM_WEBHOOK_URL`: endpoint HTTPS opcional que recibe el lead después de que Resend acepte el correo. No admite credenciales embebidas en la URL.

Las cinco primeras variables son obligatorias: si falta alguna, la API de contacto responde `503`. Reinicia `pnpm dev` después de modificar variables de entorno.

## Despliegue en Cloudflare Workers

La web se publica como el Worker `destra-web` con [`@opennextjs/cloudflare`](https://opennext.js.org/cloudflare) (configuración en `wrangler.jsonc` y `open-next.config.ts`).

```bash
pnpm preview      # build y servidor local en el runtime de Workers
pnpm run deploy   # build y despliegue (`run` es obligatorio: `pnpm deploy` es otro comando)
```

- **Variables de build** (`NEXT_PUBLIC_*`): quedan incrustadas en el bundle, así que deben existir en la máquina que compila, por ejemplo en `.env.production.local`.
- **Secretos y variables del servidor**: `pnpm exec wrangler secret put NOMBRE`. No los pongas en ficheros `.env*` al compilar, porque OpenNext los copia al bundle. En local van en `.dev.vars`.
- El formulario solo acepta tokens de Turnstile emitidos en `destra.es` o `www.destra.es`: en `workers.dev` responde `verification_failed`.
- El límite de envíos y la deduplicación viven en memoria de cada isolate, así que en Workers son orientativos.
- `public/_headers` aplica cabeceras a los ficheros estáticos; las páginas usan las de `next.config.mjs`.

## Pendiente de confirmar antes de publicar

- Confirmar el webhook opcional del CRM y su tratamiento de los campos cualificados.
- Confirmar información legal, privacidad, cookies, razón social, dominio y datos de contacto.
- No añadir canonical, `og:url`, clientes, métricas o certificaciones sin información verificada.
