---
title: 'Plan — Crear y editar plantillas de WhatsApp desde el superadmin'
description: 'El equipo crea las plantillas en la WABA del cliente (Meta o YCloud) desde el panel, con sus ejemplos de variables, y sigue su revisión desde una vista de estado por número.'
---

Rama sugerida: `feature/whatsapp-templates-authoring`, desde `develop` una vez mergeada
`feature/whatsapp-templates-import` (este trabajo usa sus columnas, sus clientes HTTP y su envío con
`parameter_name`). Abierto el 2026-12-09.

Este documento es la fuente de verdad del trabajo. Si se retoma en otra sesión, empezar por
**Estado** y **Decisiones**.

## Estado

- [x] Investigación de las APIs de Meta y YCloud (2026-12-09, ver **Referencias**).
- [x] Decisiones cerradas (2026-12-09, ver **Decisiones**).
- [x] Fase 1: crear y monitorear (2026-12-09). Migración
  `20261209130000_whatsapp_templates_authoring`. Probado con pruebas unitarias; falta crear una
  plantilla real contra Meta/YCloud.
- [x] Fase 2: editar (2026-12-09). La categoría no se edita (YCloud no lo permite y Meta no en una
  aprobada): para otra categoría se crea otra plantilla. Sin probar contra Meta/YCloud.
- [x] Fase 3: estado por webhook (2026-12-09). Probado con eventos simulados según la documentación;
  faltan las suscripciones (ver **Para salir a producción**) y ver llegar un evento real.
- [ ] Video de `whatsapp_business_management` para la App Review (crear una plantilla).

## Por qué

1. **Hoy crear una plantilla depende del cliente** o de entrar a su WhatsApp Manager. El equipo
   administra la parte de WhatsApp de todos los clientes; con la importación ya trae las que existen,
   pero no puede crear las que un agente necesita (seguimientos, recordatorios).
2. **Las plantillas creadas aquí nacen bien armadas**: nombre válido, variables con nombre que el
   agente entiende, ejemplos completos. Menos rechazos y nada que renombrar después.
3. **App Review.** Crear una plantilla desde nuestro panel y verla en WhatsApp Manager es el ejemplo
   que Meta usa para `whatsapp_business_management`.

## Lo que dicen las APIs

| | Meta (conector `meta`, token del número) | YCloud (llave de partner) |
| --- | --- | --- |
| Crear | `POST /{waba}/message_templates` | `POST /v2/whatsapp/templates` (con `wabaId` en el cuerpo) |
| Editar | `POST /{template_id}` (reemplaza todos los componentes) | `PATCH /v2/whatsapp/templates/{waba}/{name}/{language}` |
| Eliminar | `DELETE /{waba}/message_templates?name=&hsm_id=` | `DELETE /v2/whatsapp/templates/{waba}/{name}/{language}` |
| Estado | webhook `message_template_status_update` | webhook `whatsapp.template.reviewed` |
| Categoría | webhook `template_category_update` | webhook `whatsapp.template.category_updated` |

Reglas que el formulario tiene que validar antes de mandar (Meta las aplica a los dos):

- **Nombre:** `^[a-z0-9_]+$`, hasta 512. Único por nombre + idioma. El nombre de una plantilla aprobada
  que se borra no se puede reusar en 30 días.
- **Categoría:** `UTILITY` o `MARKETING`. `AUTHENTICATION` queda fuera (exige botón OTP).
- **Cuerpo:** obligatorio, hasta 1024 caracteres. Header de texto y pie: hasta 60, a lo más una
  variable en el header. Botones: hasta 10; etiqueta hasta 25; URL con a lo más una variable al final.
- **Ejemplos obligatorios** para cada variable. Posicional: `example.body_text: [["Ana", "10:00"]]`.
  (Con nombre sería `body_text_named_params`; no se usa: aquí siempre se crean posicionales.)
- **Formato:** variables pegadas (`{{1}}{{2}}`) se rechazan por `INVALID_FORMAT`. Meta también suele
  rechazar una variable al inicio o al final del cuerpo; se avisa, no se bloquea.
- **Límites:** 100 plantillas creadas por hora por WABA; 250 por WABA sin verificar (6 000 verificada).
  Revisión de hasta 24 h.
- **Editar:** solo `APPROVED`, `REJECTED` o `PAUSED`. Una aprobada: una edición cada 24 h y 10 cada 30
  días, y no se le puede cambiar la categoría. Editar la vuelve a mandar a revisión.

## Decisiones

- **Solo superadmin**, en el mismo modal de plantillas del número. Nada en el panel del cliente.
- **Los dos proveedores**, igual que la importación: Meta con el token del número (la llamada que
  cuenta para la App Review), YCloud con su API.
- **Una plantilla es de la WABA, no del número.** Se crea una vez en la WABA y se guarda en el número
  desde el que se creó. Otro número de la misma WABA la recibe con "Importar".
- **Se guarda aquí en cuanto Meta la acepta**, con `status = PENDING` y `isActive = true`: el envío ya
  rechaza las no aprobadas, así que se puede usar en cuanto Meta la aprueba, sin otro paso.
- **Sin interruptor.** El botón existe y ya.
- **Siempre posicionales** (`{{1}}`, `{{2}}`…), en los dos proveedores (decisión del 2026-12-09). Cada
  variable lleva además un nombre (`nombre_cliente`, `fecha_cita`) que se guarda en `variables.body`:
  no viaja a Meta, es la etiqueta con la que el agente sabe qué llena en cada posición. Las plantillas
  `NAMED` que lleguen por importación se siguen pudiendo enviar (ya está resuelto), pero aquí no se
  crean.
- **La captura manual se queda, como opción secundaria.** Puede hacer falta en un caso raro (por
  ejemplo, una plantilla que no se puede importar). Sigue visible, pero las acciones principales son
  **Crear en Meta** e **Importar**; "Capturar a mano" va como enlace discreto debajo, no como botón.
- **Monitoreo del estado de revisión por número** (ver **Vista de estado**): la revisión tarda hasta
  24 h y el equipo tiene que saber qué está aprobado, qué sigue en revisión y desde cuándo.
- **No se elimina en Meta desde el panel** en este trabajo. Es destructivo, afecta a todos los números
  de la WABA y bloquea el nombre 30 días. Si se hace después, con segundo factor
  (`@RequireSecondFactor`) y bitácora, como eliminar un número. "Eliminar" en el panel sigue borrando
  solo la fila local.

## Diseño

### Base de datos (`WhatsAppTemplate`)

| Columna | Tipo | Para qué |
| --- | --- | --- |
| `components` | `Json?` | Componentes completos (header, cuerpo, pie, botones, ejemplos). Editar en Meta reemplaza todos, así que hay que tenerlos. La importación también los guarda. |
| `rejectionReason` | `String?` | Motivo de Meta (`INVALID_FORMAT`, `INCORRECT_CATEGORY`…) y su recomendación, si la hay. |
| `submittedAt` | `DateTime?` | Cuándo se mandó a revisión: al crear o editar desde el panel. En las importadas de YCloud, su `createTime`; en las de Meta no hay fecha (Meta no la da) y queda NULL. |
| `statusUpdatedAt` | `DateTime?` | Cuándo cambió el estado por última vez. Lo escriben crear, editar, importar, "Actualizar estados" y los webhooks, **solo si el estado cambió**. |

Sin migraciones destructivas; todas son opcionales.

Con `submittedAt` y `statusUpdatedAt` se responde "¿cuándo se envió?" y "¿cuánto tardó?". Un historial
completo (cada cambio de estado en una tabla aparte) no hace falta para empezar: los cambios hechos
desde el panel ya quedan en la bitácora. Si se pide ver toda la línea de tiempo, se agrega después.

### Gateway

- `templates/template-authoring.ts` (puro, con tests): de la entrada del formulario al cuerpo que
  piden Meta y YCloud. Valida las reglas de arriba y arma `components` con sus `example`. Devuelve
  errores por campo para que el panel los marque.
- `MetaGraphClient.createTemplate(wabaId, token, payload)` y `editTemplate(templateId, token,
  payload)`. `YCloudPartnerClient.createTemplate(payload)` y `editTemplate(wabaId, name, language,
  payload)`.
- `WhatsappTemplateAuthoringService`:
  - Mismas comprobaciones que la importación antes de llamar a nadie: número con `wabaId` válido,
    credenciales, y que el número pertenezca a esa WABA.
  - Rechaza antes de llamar si ya existe nombre + idioma en el número (409).
  - Siempre manda `parameter_format: POSITIONAL` con `example.body_text`.
  - Crea en el proveedor y, con su respuesta (`id`/`officialTemplateId`, `status`, `category`), guarda la
    fila. Si guardar falla después de crear en Meta, lo registra en el log con el id remoto: la
    siguiente importación la recupera.
  - Errores de Meta: se muestra al superadmin `error_user_msg` (o `message`); el detalle va al log.
    El duplicado (código 100, subcódigo 2388024) se traduce a "ya existe en ese idioma".
- `WhatsappTemplateStatusService.refresh(configId)`: consulta la WABA (los mismos clientes que la
  importación) y actualiza **solo** `status`, `category`, `rejectionReason` y `statusUpdatedAt` de las
  filas que ya existen. No crea ni desactiva nada: es el botón "Actualizar estados", más seguro de
  apretar seguido que "Importar".
- Rutas en el controlador admin, con `@Audit` (`create` y `update` sobre
  `organizations/whatsapp/templates/remote`, para distinguirlas de la captura local):
  - `POST admin/organizations/:id/whatsapp/:configId/templates/remote`
  - `POST admin/organizations/:id/whatsapp/:configId/templates/refresh-status`
  - `PATCH admin/organizations/:id/whatsapp/templates/:templateId/remote` (fase 2)

### Vista de estado (monitoreo)

Dentro del modal de plantillas del número, arriba de la lista:

- **Resumen** en tarjetas con borde (sin píldoras): aprobadas, en revisión, rechazadas, pausadas o
  deshabilitadas. Cada tarjeta filtra la lista.
- **Por plantilla:** estado en texto con color; **Enviada** (`submittedAt`) y **Último cambio**
  (`statusUpdatedAt`) como fecha y hora local, más "hace 5 h"; categoría; motivo y recomendación si fue
  rechazada.
- **En revisión de más de 24 h** se marca en ámbar: es lo que Meta promete, y pasado eso conviene
  revisar en WhatsApp Manager.
- Botón **Actualizar estados** (consulta la WABA y solo cambia estados) con la hora de la última
  consulta. Con los webhooks de la fase 3, los estados llegan solos y el botón queda para forzarlo.
- La página **/admin/wb-templates** (lista de números) muestra por número cuántas plantillas están en
  revisión y cuántas rechazadas, para ver de un vistazo dónde hay algo pendiente sin abrir cada uno.

### Estado por webhook (fase 3)

Mientras no exista, el estado se refresca con "Importar" (ya funciona) o un botón "Actualizar estado".

- **Meta:** suscribir la app a los campos `message_template_status_update` y
  `template_category_update` (App Dashboard → WhatsApp → Configuración). Llegan con
  `object = whatsapp_business_account` y el id de la WABA en `entry[].id`, sin número de teléfono: se
  enrutan a los números `meta` con ese `wabaId` y la fila se busca por `externalId`
  (`message_template_id`) o nombre + idioma. Hoy `meta-webhook.parser.ts` ignora todo lo que no sea
  `messages` o `smb_message_echoes`: se agrega este caso sin tocar el de mensajes.
- **YCloud:** `whatsapp.template.reviewed` y `whatsapp.template.category_updated`, firmados con
  `YCloud-Signature`. Encajan en el webhook de partner que ya verifica la firma
  (`ycloud-partner-webhook.controller.ts`). Hay que suscribir esos eventos en la consola de YCloud.
- Al llegar: actualizar `status`, `category`, `rejectionReason` y `statusUpdatedAt`. Si pasa a
  `REJECTED`, `PAUSED` o
  `DISABLED`, avisar al equipo (notificación interna existente), porque los seguimientos que la usan
  van a fallar.
- Idempotente: el mismo evento dos veces deja el mismo estado. Pasa por la deduplicación de webhooks
  (`WebhookDedupService`), como los mensajes.

### UI (superadmin, modal de plantillas)

- Acciones principales arriba: **Crear en Meta** (o **en YCloud**) e **Importar**, deshabilitadas sin
  `wabaId`. Debajo, un enlace discreto **Capturar a mano** que abre el formulario de hoy.
- Formulario de creación:
  - Nombre (se normaliza mientras se escribe: minúsculas y `_`), idioma (lista corta: `es_MX`, `es`,
    `en_US`, `en`), categoría (`UTILITY` / `MARKETING`, con una línea que explique la diferencia).
  - Cuerpo con un botón **Insertar variable** que agrega el siguiente `{{n}}`; la numeración se
    mantiene seguida aunque se borre una. Por cada variable: nombre para el agente y ejemplo, los dos
    obligatorios.
  - Opcionales: header de texto, pie, botones de respuesta rápida, URL fija y teléfono.
  - Vista previa tipo burbuja de WhatsApp con los ejemplos puestos.
  - Errores por campo antes de mandar; el de Meta, si lo hay, arriba del formulario.
- En la lista: estado en texto con color (ya existe) y, si fue rechazada, su motivo (ver
  **Vista de estado**).
- Fase 2: **Editar en Meta** solo en `APPROVED`, `REJECTED` o `PAUSED`. Si está aprobada, un aviso de
  los límites (una edición al día, vuelve a revisión, la categoría no cambia).
- Textos en `messages/es.json` y `messages/en.json`.

## Fases

1. **Crear y monitorear** (lo que pide la App Review y lo que el equipo necesita para seguir la
   revisión): columnas, constructor puro, clientes, servicios de creación y de estado, rutas, formulario,
   vista de estado, captura manual como opción secundaria y tests.
2. **Editar:** ruta, servicio y UI. Necesita `components` guardados; las plantillas importadas antes de
   esta fase se reimportan para tenerlos.
3. **Webhooks de estado y categoría**, con aviso al equipo en rechazos y pausas.

## Por confirmar

1. ~~Si YCloud acepta variables con nombre~~: ya no aplica, siempre se crean posicionales.
2. Si YCloud manda los eventos de plantillas de las WABA de los clientes al webhook de partner o hace
   falta otro endpoint.
3. Que nuestra app esté suscrita a los campos de plantillas en el App Dashboard (fase 3) y que cada
   WABA del conector `meta` tenga la app en `subscribed_apps` (si llegan mensajes, ya está).

## Para salir a producción

1. Migración `20261209130000_whatsapp_templates_authoring` (`components`, `rejectionReason`,
   `submittedAt` y `statusUpdatedAt`; solo `ADD COLUMN` nulas), en bloque `DO` con su registro (ver
   `CLAUDE.md`). Va después de `20261209120000_whatsapp_templates_import`.
2. Fase 3, suscripciones:
   - **Meta:** App Dashboard → WhatsApp → Configuración → campos `message_template_status_update` y
     `template_category_update`, en la misma URL del webhook de mensajes. La firma se valida con el
     `appSecret` de los números `meta` de esa WABA: un número `meta` sin `wabaId` no recibe estos
     eventos.
   - **YCloud:** agregar `whatsapp.template.reviewed` y `whatsapp.template.category_updated` al
     endpoint **de partner** (`/whatsapp-config/ycloud-partner-webhook`), no al de mensajes: en el de
     mensajes se ignoran.
   - `SUPPORT_EMAIL_TO` en el gateway: a donde llega el aviso de plantilla rechazada, pausada o
     deshabilitada.
3. El checklist de la importación sigue aplicando si se despliegan juntas
   (`docs/plans/importar-plantillas-whatsapp.md`).

## Pruebas

- Unitarias del constructor: posicional, numeración seguida, ejemplos, cada regla de validación,
  header, pie y botones.
- Estado: "Actualizar estados" solo cambia filas existentes; `statusUpdatedAt` solo se mueve si el
  estado cambió; el resumen cuenta bien por estado.
- Servicio: crea y guarda; duplicado local (409) sin llamar al proveedor; error de Meta sin escribir
  nada; número fuera de la WABA.
- Webhooks: Meta y YCloud actualizan la fila correcta; evento repetido; WABA sin números.
- Manual: crear una plantilla con nuestro número de prueba (conector `meta`), verla en WhatsApp
  Manager, esperar la aprobación y mandarla en un seguimiento.

## Video para la App Review (`whatsapp_business_management`)

Con el panel en inglés:

1. Superadmin → organización de prueba → número del conector `meta` → plantillas.
2. **Create in Meta**: nombre, categoría `UTILITY`, cuerpo con dos variables y sus ejemplos. Enviar.
3. Aparece en la lista como `PENDING`, con su fecha de envío, y suma uno a "en revisión".
4. Abrir WhatsApp Manager y mostrar la misma plantilla en revisión (o aprobada).
5. Opcional: importar y mostrar el estado actualizado.

## Referencias

- Meta: template management, overview y components en
  `developers.facebook.com/documentation/business-messaging/whatsapp/templates/`; webhooks
  `message_template_status_update` y `template_category_update`.
- YCloud: `docs.ycloud.com/api-reference/whatsapp-templates/` (create, edit, delete) y webhooks
  `whatsapp.template.reviewed`, `whatsapp.template.category_updated`.
