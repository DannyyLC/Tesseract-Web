---
title: 'Plan — Importar plantillas de WhatsApp desde Meta/YCloud'
description: 'El equipo trae las plantillas de la WABA de cada número desde el panel de superadmin, en vez de capturarlas a mano. También es el uso real de whatsapp_business_management para la App Review de Tech Provider.'
---

Rama sugerida: `feature/whatsapp-templates-import`, **desde `develop` después de que se mergee
`feature/embedded-signup-meta-ycloud`** (esa rama trae `WhatsAppConfig.wabaId` y `ycloud-api.ts`, que
este trabajo necesita). Abierto el 2026-12-08.

Este documento es la fuente de verdad del trabajo. Si se retoma en otra sesión, empezar por
**Estado** y **Decisiones**.

## Estado

- [x] Alcance y ubicación acordados (2026-12-08): solo importar, solo superadmin.
- [x] `feature/embedded-signup-meta-ycloud` mergeada a `develop` (#15) y desplegada (2026-12-09).
- [x] Eventos de partner de YCloud filtran por `provider = 'ycloud'` (`7468be16`).
- [x] Rama `feature/whatsapp-templates-import` desde `develop` (2026-12-09).
- [x] Backend, migración (`20261209120000_whatsapp_templates_import`), UI, tool de Python y tests
      (2026-12-09). `build:all`, suite del gateway y tests de la tool en verde. Migración aplicada
      en la base local.
- [ ] Prueba manual contra Meta. Pendiente: en local no hay un número `meta` con token ni `wabaId`
      (2026-12-09). Hace falta el número de prueba con sus credenciales para correrla.
- [ ] Grabar el video de `whatsapp_business_management` para la App Review.

## Por qué

1. **Hoy las plantillas se capturan a mano.** El superadmin escribe nombre, idioma, cuerpo y
   variables de una plantilla que ya existe en Meta (`WhatsappTemplatesAdminModal`). Si se equivoca en el
   nombre o en el número de variables, el seguimiento falla al enviar y nadie se entera hasta que
   revisa logs.
2. **El cliente no gestiona plantillas.** Pedirle que lo haga depende de su tiempo y de que se acuerde.
   El equipo administra la parte de WhatsApp de todos los clientes, así que la consulta la hacemos
   nosotros desde el panel de superadmin.
3. **App Review de Tech Provider.** Meta pide demostrar el uso de `whatsapp_business_management`. Leer
   las plantillas de la WABA con el token de nuestra app (conector `meta`) es ese uso, y es una llamada
   que queda registrada a nombre de nuestra app. Lo que pasa por YCloud usa la app de YCloud y no cuenta.

## Decisiones

- **Solo importar, no crear.** Crear plantillas desde el panel se evalúa después.
- **Solo superadmin.** Endpoint en el controlador admin y botón en el modal de plantillas que ya existe
  (lo usan `channels-tab.tsx` y `/admin/wb-templates`). Nada en el panel del cliente.
- **Las dos fuentes.** Números `meta` → Graph API con el token del número. Números `ycloud` → API de
  YCloud. Así también sirve para los clientes actuales, no solo para el video.
- **Nunca se borra.** Una plantilla local que ya no existe en la WABA se marca inactiva y se reporta.
- **Lo que el equipo ya editó se respeta.** `displayName` y los nombres de variables no se pisan si la
  plantilla sigue teniendo el mismo número de variables.
- **Sin interruptor** (`X_ENABLED`): el botón existe y ya.

## Diseño

### Base de datos (`WhatsAppTemplate`)

Columnas nuevas, todas opcionales para no romper las plantillas capturadas a mano:

| Columna           | Tipo        | Para qué |
| ----------------- | ----------- | -------- |
| `externalId`      | `String?`   | Id de la plantilla en Meta. |
| `status`          | `String?`   | `APPROVED`, `PENDING`, `REJECTED`, `PAUSED`, `DISABLED`… Texto y no enum: Meta agrega estados. |
| `category`        | `String?`   | `MARKETING`, `UTILITY`, `AUTHENTICATION`. |
| `parameterFormat` | `String?`   | `POSITIONAL` o `NAMED`. Cambia cómo se envía (ver **Envío**). |
| `syncedAt`        | `DateTime?` | Última importación. NULL = capturada a mano y nunca sincronizada. |

Y `@@unique([whatsAppConfigId, name, language])`, que es la llave del upsert. **Antes de crear la
migración** hay que buscar duplicados en producción (ver **Por confirmar**); si los hay, resolverlos a
mano primero o la migración falla.

### `wabaId` en números dados de alta a mano

La columna llega con la rama de YCloud y se llena con el webhook de Embedded Signup. Los números dados
de alta a mano desde el superadmin (de Meta y de YCloud) quedan en NULL:

- Campo `wabaId` en el alta y la edición de números del superadmin, para los dos proveedores.
  **Opcional** (cambio respecto a la primera versión del plan, que lo pedía obligatorio en Meta): sin él
  el número funciona igual, solo no se puede importar.
- Sin `wabaId`, el botón de importar queda deshabilitado con el motivo a la vista.
- Antes de traer nada, la importación confirma que el número pertenece a esa WABA (Meta:
  `GET /{waba}/phone_numbers` contiene su `phoneNumberId`; YCloud: `listPhoneNumbers` contiene su
  teléfono). Un `wabaId` mal capturado da error en vez de importar plantillas de otro negocio.
- Ya resuelto en `7468be16`: los eventos de partner de YCloud (p. ej. `PARTNER_REMOVED`) solo tocan
  números con `provider = 'ycloud'`, así que llenar `wabaId` en un número `meta` es seguro.

### Gateway

- `WhatsappTemplateImportService` (archivo nuevo en `whatsapp-config/`):
  - `fetchRemoteTemplates(config)` según `provider`:
    - `meta`: `GET /{wabaId}/message_templates?fields=id,name,language,status,category,parameter_format,components&limit=100`
      con el `accessToken` descifrado del número; seguir `paging.next`.
    - `ycloud`: `GET /v2/whatsapp/templates` filtrando por `wabaId`, con `ycloudHeaders()`; paginar.
  - Ambos se normalizan a una forma común: nombre, idioma, estado, categoría, formato, texto del cuerpo,
    variables de header/cuerpo/botones y qué componentes no soportamos.
  - `importTemplates(configId)`: upsert por (config, nombre, idioma) en una transacción y devuelve un
    resumen `{ created, updated, deactivated, unsupported }`.
- Reglas del upsert:
  - **Nueva:** `displayName = name`; `body` = texto del componente BODY; variables `NAMED` → los
    nombres de Meta; `POSITIONAL` → `variable_1…n` (el equipo las renombra para que el agente entienda
    qué llena). `isActive` solo si `status = APPROVED`.
  - **Existente:** actualizar `body`, `status`, `category`, `parameterFormat`, `externalId`,
    `syncedAt`. Si cambió el número de variables, reemplazar los nombres y reportarlo; si no, dejar los
    del equipo.
  - **Local sin contraparte en la WABA:** `isActive = false`, reportada en el resumen.
  - **Componentes no soportados** (header de imagen/video/documento, botón URL con variable, carrusel,
    autenticación con OTP): se importan inactivas y se listan en `unsupported`, porque hoy el envío no
    sabe llenarlas.
- Endpoint: `POST admin/organizations/:id/whatsapp/:configId/templates/import`, con los guards del
  controlador admin y `@Audit('import', 'organizations/whatsapp/templates')` para que quede en la
  bitácora.
- Errores de Meta/YCloud (token vencido, sin permiso, WABA equivocada): mensaje claro al superadmin; el
  detalle va a logs. No se toca la base si la consulta falla.

### Envío

`BaseWBTransporter.buildTemplateComponents` hoy solo manda parámetros posicionales. Una plantilla
`NAMED` exige `parameter_name` en cada parámetro, o Meta la rechaza. Pasar `parameterFormat` y los
nombres en `WBTemplate` y agregar `parameter_name` cuando corresponda. Lo usan los dos transporters, así
que el cambio queda en un solo lugar.

Además, rechazar antes de enviar una plantilla con `status` distinto de `APPROVED` (cuando el estado es
conocido) con un error claro, en vez de esperar a que lo haga Meta.

### UI (superadmin)

En `WhatsappTemplatesAdminModal`:

- Botón **Importar desde Meta** (o **desde YCloud**, según el proveedor del número), deshabilitado sin
  `wabaId`.
- Al terminar, un aviso con el resumen (creadas, actualizadas, desactivadas, no soportadas).
- En cada fila: estado y categoría en **texto plano con color**, sin píldoras (convención de la UI), y
  la fecha de la última importación.
- El formulario manual se queda para corregir nombres de variables y `displayName`. El nombre y el
  idioma de una plantilla importada no se editan: son su llave en Meta.

Textos en `messages/es.json` y `messages/en.json`.

## Lo que quedó distinto o de más

- La razón de "no soportada" se guarda como código (`unsupportedReason`: `header_media`,
  `button_type`…) y la UI la traduce.
- Una WABA que responde sin plantillas no desactiva nada: es más probable un error que una WABA vaciada.
- `send_bulk_whatsapp` (Python) también manda `parameter_name` en plantillas `NAMED`, y el gateway ya
  no le pasa plantillas no aprobadas o no soportadas. Lo mismo el selector de plantillas de eventos
  programados.
- El historial de eventos programados llena `{{nombre}}`, no solo `{{1}}`.
- Editar y borrar plantillas desde el superadmin ahora quedan en la bitácora.
- En una plantilla importada, el superadmin solo edita el nombre para mostrar y, si es posicional, los
  nombres de sus variables; lo demás viene de Meta.

## Por confirmar

1. Duplicados de (config, nombre, idioma) en producción antes de la migración:

   ```sql
   SELECT "whatsAppConfigId", name, language, count(*)
   FROM whatsapp_templates
   GROUP BY 1, 2, 3
   HAVING count(*) > 1;
   ```

2. ~~Endpoint de YCloud~~: confirmado en su referencia, `GET /v2/whatsapp/templates` con
   `filter.wabaId`, `page` y `limit` (máx. 100). No trae `parameter_format`: se deduce del texto.
   Falta ver en la prueba manual que la llave global vea las WABA de los clientes.
3. Que el token de los números `meta` tenga `whatsapp_business_management`; si no, la consulta responde
   error 200 de permisos.

## Para salir a producción

No desplegar sin cumplir estos pasos, en este orden:

1. Correr en Cloud SQL la consulta de duplicados de **Por confirmar**. Si devuelve filas, resolverlas
   antes de migrar: la llave única nueva hace fallar la migración.
2. `pnpm run db:pendientes` y aplicar la migración en un bloque `DO` con su registro en
   `_prisma_migrations` (ver `CLAUDE.md`).
3. Llenar el `wabaId` de los números con conector `meta` desde el superadmin.

## Fuera de alcance

- Crear, editar o borrar plantillas en Meta desde el panel.
- Mantener el estado al día con el webhook `message_template_status_update`. Por ahora el estado se
  refresca al volver a importar.
- Cualquier cosa en el panel del cliente.

## Pruebas

- Unitarias: normalización de la respuesta de Meta y de YCloud; reglas del upsert (nueva, existente,
  cambio de variables, desaparecida, no soportada); `parameter_name` en el envío `NAMED`.
- Manual: con nuestro número de prueba en el conector `meta`, importar, revisar el resumen y mandar un
  seguimiento con una plantilla importada.
- Build con `pnpm run build:all`.

## Video para la App Review (`whatsapp_business_management`)

Con el panel en inglés:

1. Entrar al superadmin, abrir la organización de prueba y el número conectado con el conector `meta`.
2. Abrir las plantillas y pulsar **Import from Meta**; aparece la lista con su estado.
3. Abrir WhatsApp Manager y mostrar las mismas plantillas con el mismo estado.
4. Opcional: programar un seguimiento con una plantilla importada y mostrarlo llegar al celular.

Texto en pantalla sugerido: *"We read each client's approved message templates from their WhatsApp
Business Account so our agents send follow-ups with the exact approved content."*
