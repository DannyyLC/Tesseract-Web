---
title: 'Plan — Eventos programados'
description: 'Mecanismo único de eventos con fecha (plataforma, organización, workflow y conversación) que funciona con Cloud Run escalado a cero: Cloud Scheduler despierta, un despachador reparte en Cloud Tasks y un ejecutor atiende cada evento.'
---

Rama sugerida: `feat/eventos-programados` (sale de `develop`). Abierto el 2026-11-24.

Este documento es la fuente de verdad del trabajo. Si se retoma en otra sesión, empezar por
**Estado** y **Decisiones**.

## Estado

- [x] Diseño conceptual acordado (niveles, estados, caducidad, reglas de cierre y HITL, límites).
- [x] Arquitectura de ejecución acordada (Scheduler → despachador → Cloud Tasks → ejecutor).
- [x] Decisiones cerradas el 2026-11-25 (ver **Decisiones**).
- [x] Cola `tesseract-events` y job `tesseract-events-dispatcher` creados en la consola; el job
      está **pausado** hasta el deploy del endpoint.
- [ ] Fase 1 en adelante: código sin empezar.

## Por qué

1. **Seguimiento de leads (RGM).** El cliente pidió que el agente retome a los prospectos que
   dejan de contestar. No es un caso aislado: un dentista necesita recordatorios de cita, y
   cualquier organización necesita reglas propias de cierre. Se diseña como **mecanismo de
   eventos**, no como "seguimientos".
2. **Hoy las tareas programadas no son confiables.** Todas viven dentro del proceso del gateway
   (`@nestjs/schedule`) y Cloud Run escala a cero: si no hay instancia encendida a la hora del
   cron, no corre.
   - `platform/scheduling/cron-jobs.service.ts`: limpieza de verificaciones (cada hora), cierre
     de conversaciones, refresh tokens, claims de webhooks y notificaciones (00:00), sondeo de
     credenciales de tools (03:00) y reintento de CFDI (04:00).
   - `platform/audit/audit.service.ts`: purga de la bitácora (03:30).
   - `automation/cron-triggers`: los cron triggers de workflows se registran en memoria al
     arrancar (`onModuleInit`).
3. **El cierre de conversaciones no es obligatorio.** `Workflow.inactivityHours` es `null` =
   "sin límite temporal". Una conversación que nunca se cierra acumula historial sin límite; la
   plataforma tiene que imponer un cierre con topes.

## Conceptos

### Evento programado

Un registro con fecha que, al llegar su momento, dispara algo. **La fila en la base es la fuente
de verdad**; Cloud Tasks solo transporta.

### Niveles

| Nivel | Ejemplo | Quién lo ve | Quién lo edita |
|---|---|---|---|
| `PLATFORM_INTERNAL` | Limpieza de refresh tokens, purga de bitácora | Solo super admin | Solo super admin |
| `PLATFORM_ENFORCED` | Cierre de conversaciones de cada organización | La organización | La organización, dentro de los topes; no lo puede borrar |
| `ORGANIZATION` | Evento propio de la organización | La organización | La organización |
| `WORKFLOW` | Evento propio de un workflow | La organización | La organización |
| `CONVERSATION` | Seguimiento de RGM, recordatorio del dentista | La organización y el agente de esa conversación | La organización y el agente |

- Los `PLATFORM_INTERNAL` no tienen `organizationId`. **El filtro va en la consulta del
  backend**, no solo en la UI: ningún endpoint de organización puede devolverlos, aunque se arme la
  petición a mano.
- No hay distinción de permisos entre lo que creó una persona y lo que creó el agente: cualquiera
  con acceso puede listar, editar o eliminar. Sí se guarda **quién lo creó y quién lo editó por
  última vez** (persona, agente o sistema) para auditoría, y cada cambio va a la bitácora.

### Notas

Cada evento tiene un campo de notas para que la gente recuerde qué es ("no lo borres, es la cita
del jueves"). **El agente las recibe**, así que la UI debe avisar que lo escrito ahí lo lee el
agente. Al despertar al agente, la nota llega marcada como dato del evento, no como mensaje del
cliente ni como instrucción del sistema. Largo máximo configurable (ver **Límites**).

## Modelo de datos

Tabla `scheduled_events` (nombres tentativos):

| Campo | Notas |
|---|---|
| `id` | UUID |
| `level` | Enum de **Niveles** |
| `organizationId`, `workflowId`, `conversationId` | Opcionales según el nivel |
| `action` | Qué ejecuta: `AGENT_TURN`, `CLOSE_INACTIVE_CONVERSATIONS`, `CLEANUP_REFRESH_TOKENS`, … |
| `dueAt` | `timestamp(3)` en UTC |
| `recurrence` | Expresión cron + zona IANA. **Solo** niveles de plataforma, organización y workflow |
| `notes` | Texto, con largo máximo |
| `toleranceMinutes` | Retraso máximo aceptado para este evento (ver **Límites**). `NULL` en acciones del sistema: no caducan |
| `status` | Ver **Estados** |
| `version` | Sube en cada edición; forma parte del nombre de la tarea |
| `attempts`, `lastError` | Diagnóstico |
| `createdByType`, `createdById`, `updatedByType`, `updatedById` | Persona, agente o sistema |
| `executedAt`, `createdAt`, `updatedAt` | |

Índices:
- **Parcial** sobre `dueAt` `WHERE status = 'PENDING'`: el despachador solo recorre pendientes,
  así la tabla puede crecer sin que la consulta se vuelva lenta.
- `(conversationId, status)` para el CRUD del agente y para validar el cierre de conversaciones.
- En producción, `CREATE INDEX CONCURRENTLY` fuera de una transacción (ver CLAUDE.md).

### Cambios en tablas existentes

- `Conversation.lastInboundAt`: hora del último mensaje **del cliente**. Hoy solo existen
  `lastMessageAt` y `lastMessageRole`, que cuentan cualquier mensaje; la ventana de 24 h se mide
  contra el del cliente.
- `WhatsAppTemplate.body`: el texto de la plantilla. Hoy solo se guardan nombre, idioma y nombres
  de variables; sin el texto, el agente no sabe qué está llenando y el historial no puede mostrar
  el mensaje real.
- Plantilla de eventos por workflow: **una sola** por canal (WhatsApp, y Messenger cuando exista).
  Dónde se guarda (config del workflow o columna) se decide al implementar.

## Estados

| Estado | Significa | Siguiente |
|---|---|---|
| `PENDING` | Esperando su hora | El despachador o el encolado inmediato lo pasan a `QUEUED` |
| `QUEUED` | Ya hay una tarea en Cloud Tasks | Este estado es lo que impide que se vuelva a tomar |
| `RUNNING` | El ejecutor empezó | Si un reintento lo encuentra así, **no** reenvía: lo marca `FAILED` |
| `DONE` | Se ejecutó | Si es recurrente, se crea o reprograma la siguiente ocurrencia |
| `EXPIRED` | Llegó tarde o la conversación estaba cerrada o en HITL | Nunca se vuelve a ejecutar |
| `FAILED` | Error al ejecutar | Queda `lastError` para revisión |

- **Eliminar es borrar la fila.** No hace falta un estado "cancelado": si la tarea ya estaba en
  Cloud Tasks, el ejecutor no encuentra el evento y termina sin hacer nada.
- **Editar un evento en `QUEUED`** sube `version` y lo regresa a `PENDING`. La tarea vieja llega
  con otra versión y se descarta sola; no hay que borrarla de Cloud Tasks.
- `EXPIRED`, `DONE` y `FAILED` se quedan en la tabla, visibles en el panel y la bitácora, hasta
  que los purga la retención (ver **Fase 1**).

## Despacho

```
Cloud Scheduler ──(cada hora)──▶ Despachador ──▶ Cloud Tasks ──(1 tarea = 1 evento)──▶ Ejecutor
   despierta                     reparte          cola con freno                      hace el trabajo
```

- **Cloud Scheduler** llama cada hora (`0 * * * *`, UTC) a `POST /api/scheduled-events/internal/dispatch`
  con OIDC. La frecuencia se puede subir después cambiando solo el job y `W`.
- **Despachador**: módulo del gateway, no un microservicio. No ejecuta nada:
  1. Marca `EXPIRED` los `PENDING` cuyo retraso ya supera su `toleranceMinutes`, en una sola
     sentencia. Los de acciones del sistema no caducan.
  2. Toma en lotes (~500) los `PENDING` con `dueAt <= now + W` usando
     `FOR UPDATE SKIP LOCKED`, los pasa a `QUEUED` y por cada uno crea una tarea con
     `scheduleTime = dueAt` y nombre `evento-<id>-v<version>`. Así la precisión es al segundo
     aunque el despachador corra cada hora.
  3. Recupera huérfanos: `QUEUED` cuya hora ya pasó la tolerancia sin ejecutarse (por ejemplo,
     falló la creación de la tarea) → los vuelve a encolar o los marca `EXPIRED`.
  4. Repite por lotes hasta vaciar o agotar su presupuesto de tiempo. En memoria solo hay los IDs
     de un lote: lo que pesa es cuántos eventos vencen en la ventana, no cuántas organizaciones
     hay.
- **Puede haber más de una corrida a la vez** (varias instancias de Cloud Run, Scheduler entrega
  al menos una vez, deploys, reintentos). `SKIP LOCKED` + el paso atómico a `QUEUED` garantizan
  que cada evento lo toma una sola.
- **Encolado inmediato.** Al crear o editar un evento con `dueAt < now + W`, se encola en ese
  momento. No hace falta saber cuándo corrió el despachador: corre al menos una vez cada `W`, así
  que lo que vence más lejos siempre encuentra una corrida antes. Si el despachador y la creación
  lo intentan a la vez, solo uno logra el paso a `QUEUED`.

Variables de entorno nuevas del gateway:

| Variable | Valor inicial | Uso |
|---|---|---|
| `GCP_EVENTS_QUEUE` | `tesseract-events` | Cola dedicada, separada de `tesseract-whatsapp` |
| `EVENTS_DISPATCH_WINDOW_MINUTES` (`W`) | `65` | Debe ser ≥ intervalo del Scheduler, con margen |
| `EVENTS_TOLERANCE_MIN_MINUTES` | `10` | Tolerancia mínima que se puede dar a un evento |
| `EVENTS_TOLERANCE_MAX_MINUTES` | `1440` | Tolerancia máxima (24 h) |
| `EVENTS_TOLERANCE_DEFAULT_MINUTES` | `120` | Tolerancia si el evento no la define (2 h) |
| `EVENTS_RETENTION_DAYS` | `90` | Antigüedad a la que se purgan eventos terminados |
| `CONVERSATION_INACTIVITY_MIN_HOURS` | `1` | Tope inferior del cierre por inactividad |
| `CONVERSATION_INACTIVITY_MAX_HOURS` | `720` | Tope superior (30 días) |
| `CONVERSATION_INACTIVITY_DEFAULT_HOURS` | `168` | Si el workflow no lo define (7 días) |

**Qué va en variables de entorno y qué en la base:** los valores de plataforma (ventana,
tolerancias, retención, topes de cierre, nombre de la cola) van en variables de entorno. Los
límites que dependen del plan o de la organización (pendientes por conversación, separación,
horizonte) van en la base, como los demás límites del plan, para cambiarlos por cliente sin
redeploy. Los límites de velocidad de la cola se cambian en la consola de Cloud Tasks.

**Tolerancia y ventana:** un evento con tolerancia menor que `W` no tiene segunda oportunidad si
falla su primer intento de entrega (la recuperación de huérfanos llega con la siguiente corrida).
Es aceptable para avisos con hora crítica ("su cita es en 15 minutos").

`CloudTasksService.enqueue` hoy solo acepta `delaySeconds`: agregar hora absoluta
(`scheduleTime`) y permitir elegir la cola.

## Ejecución

`POST /api/scheduled-events/internal/execute`, protegido con OIDC. Una petición = un evento.

1. Relee el evento. Si no existe, o su `version` no coincide, o no está `QUEUED` → 200 sin hacer
   nada.
2. Si el retraso supera su `toleranceMinutes` → `EXPIRED`.
3. Pasa a `RUNNING` con una actualización condicional (`WHERE status = 'QUEUED' AND version = …`).
4. Ejecuta según `action`:
   - **`AGENT_TURN`** (nivel conversación):
     - Si la conversación está cerrada o en HITL → `EXPIRED`. Quien la cerró o activó la HITL
       asumió eso; el sistema no lo compensa.
     - Toma el **mismo candado de turno de Redis** que los mensajes entrantes
       (`ChannelMessageQueueService.acquireTurn`). Si está ocupado, responde 503 y Cloud Tasks
       reintenta en segundos, sin perder el evento: se revierte a `QUEUED` antes de responder.
     - Corre el workflow con el evento como entrada (nota, cuándo y quién lo creó). En el
       historial queda **marcado como evento**, no como mensaje del cliente.
     - El agente decide: mandar mensaje, programar el siguiente evento o no hacer nada.
     - Antes de correrlo, el ejecutor decide el **modo** según la ventana de 24 horas (ver
       **Ventana de 24 horas y plantillas**).
     - Si el turno no produce respuesta, **no se envía nada**.
   - **Acciones del sistema** (cierre de conversaciones, limpiezas): trabajan por bloques
     (≈1,000 filas por sentencia) dentro de la misma ejecución. Si no terminan a tiempo, el evento
     se reprograma a sí mismo para continuar.
5. `DONE`. Si es recurrente, calcula la siguiente ocurrencia.

**Nunca mandar dos veces al cliente.** Por eso existe `RUNNING`: un reintento que lo encuentra
así no reenvía. Para mensajes al cliente se prefiere perder uno a duplicarlo.

## Ventana de 24 horas y plantillas

Regla de plataforma, igual para todos los workflows (no es lógica del workflow). Se mide contra
`Conversation.lastInboundAt`.

**WhatsApp**
- **Dentro de la ventana:** modo normal; el agente escribe libre.
- **Fuera de la ventana:** **modo plantilla**.
  - Cada workflow con WhatsApp define **una sola** plantilla para eventos. No hay nada que elegir.
  - El agente recibe una sola herramienta, `enviar_plantilla(campos)`. **Si la llama, se envía;
    si no la llama, no se envía nada.** Cualquier texto libre del turno se descarta.
  - Si la plantilla no tiene campos, igual tiene que llamar `enviar_plantilla()` sin argumentos:
    la decisión de enviar sigue siendo suya (por ejemplo, no envía si el cliente pidió que no le
    escriban).
  - El gateway valida plantilla activa, campos completos y largos, y la envía por el mismo camino
    que `send_bulk_whatsapp`. Si falla, el evento queda `FAILED` con el motivo. Si el workflow no
    tiene plantilla, `FAILED` "sin plantilla disponible".
  - En el historial se guarda el texto ya llenado (de `WhatsAppTemplate.body`), para que el agente
    sepa después qué se mandó.

**Messenger** (lo usa Autos)
- También tiene ventana de 24 h (hasta 7 días si el cliente llegó por un anuncio de clic a
  Messenger).
- Las etiquetas de mensaje se retiraron a inicios de 2026; fuera de la ventana solo quedan
  **plantillas de utilidad** (citas, pedidos, cuenta; sin contenido promocional) o mensajes de
  marketing con aceptación previa del cliente. *Confirmar contra la documentación de Meta antes de
  implementar: lo anterior viene de fuentes de proveedores.*
- Diseño: misma regla que WhatsApp, con **una** plantilla de utilidad por workflow. Sirve para
  recordatorios; un **seguimiento de ventas** fuera de la ventana queda `EXPIRED` hasta que exista
  el permiso de marketing.
- Es trabajo nuevo: hoy no existe un equivalente a `WhatsAppTemplate` para Messenger.
- Quitar el texto de relleno en inglés que manda el worker de Messenger cuando un turno no trae
  respuesta ("Received your message, but no response generated..."): con eventos, un turno sin
  respuesta debe significar "no enviar".

## Reglas de negocio

- **Cerrar la conversación o activar la HITL no borra sus eventos.** Ambas cosas son reversibles y
  un cierre por accidente no debe perder nada. Lo que venza mientras tanto caduca (ver
  **Ejecución**).
- **No se puede cerrar una conversación con eventos pendientes**, ni desde el panel ni por el
  cierre automático. El panel responde con un error claro ("tiene eventos programados; elimínalos
  primero") y el cierre automático simplemente la salta y la cierra en una corrida posterior.
- Con el horizonte máximo de **Límites**, una conversación nunca queda abierta más que
  horizonte + inactividad: las dos reglas juntas impiden la acumulación.
- **El agente decide** cuándo dar seguimiento y cuándo dejar de darlo (por ejemplo, "ya no me
  escriban"). El sistema no cancela eventos por su cuenta, salvo caducidad.
- **Cierre por inactividad:** el valor sigue siendo **por workflow** (`inactivityHours`), porque
  una organización puede tener un flujo que conviene cerrar rápido y otro que conviene mantener
  abierto. La plataforma lo acota con sus topes, y `NULL` deja de significar "nunca": toma el valor
  por defecto. Lo ejecuta **un** `PLATFORM_ENFORCED` por organización, cada hora, que aplica el
  valor de cada workflow.

## Límites

Se manejan como los demás límites del plan (API keys, usuarios, workflows), con opción de
override por organización:

| Límite | Valor inicial | Override |
|---|---|---|
| Horizonte máximo de un evento | 1 mes | Sí, por organización con motivo |
| Eventos pendientes por conversación | 3 | Sí |
| Separación mínima entre eventos de una conversación | 1 hora | Sí |
| Largo máximo de la nota | 1,000 caracteres | No |
| Tolerancia de un evento | 10 min a 24 h; 2 h por defecto (variables de entorno) | Por evento, dentro del rango |
| Horario de envío | Horario hábil en la zona de la organización (`resolveTimezone()`) | Sí |
| Cierre por inactividad | 1 h a 30 días; 7 días por defecto (variables de entorno) | Por workflow, dentro del rango |
| Retención de eventos terminados | 90 días (variable de entorno) | No |
| Recurrencia en eventos de conversación | No permitida | No |

## Tools del agente

`listar_eventos`, `crear_evento`, `editar_evento`, `eliminar_evento`.

- Alcance fijo a la conversación en curso. El ID de conversación lo pone el gateway en un token
  firmado, igual que hoy `INTERVENTION_TOKEN_SECRET` para la HITL. El agente **nunca** lo recibe
  como argumento.
- Respetan los mismos límites que la API.
- Son tools reales del motor (como `dataset` o `human_intervention`), no signal tools: necesitan
  leer y escribir.

## API y UI

- **Controladores** `user-ui` (organización), `admin` (super admin, incluye internos) e
  `internal` (despacho y ejecución).
- **UI**: lista de eventos por conversación, workflow y organización, con creación, edición,
  eliminación, notas y estado. Mensaje de error al intentar cerrar una conversación con eventos.
- **Bitácora**: crear, editar, eliminar y cada ejecución (`DONE`, `EXPIRED`, `FAILED`).

## Configuración en Google Cloud (consola)

Por ahora todo se crea desde la consola, como el resto de la infraestructura. Se documenta aquí
para que sea repetible.

**Cola de Cloud Tasks** — ✅ creada el 2026-11-25 desde la consola:
- Nombre `tesseract-events`, región `us-central1`, tipo envío (push).
- 20 envíos por segundo, 50 simultáneos. El de simultáneos es el freno real (~5 eventos/s con
  turnos de ~10 s); antes de subirlo, revisar conexiones de Cloud SQL y máximo de instancias del
  gateway.
- 5 intentos, duración máxima 0 (sin límite: la tolerancia del evento decide), retirada mínima
  10 s, máxima 300 s, 4 duplicaciones. Logging apagado.

**Job de Cloud Scheduler** — ✅ creado el 2026-11-25 y **PAUSADO** hasta el deploy del endpoint:
- Nombre `tesseract-events-dispatcher`, región `us-central1`, frecuencia `0 * * * *`, zona
  Africa/Abidjan (GMT+0 sin horario de verano, equivale a UTC).
- `POST https://gateway-770998910370.us-central1.run.app/api/scheduled-events/internal/dispatch`,
  cuerpo `{}`, encabezado `Content-Type: application/json`. Ruta según la convención
  `<módulo>/internal/...` de los workers existentes: **el controlador debe usar exactamente esta
  ruta**.
- OIDC con `tesseract-gateway-sa@…` (la misma de `GCP_TASKS_SERVICE_ACCOUNT`, que ya acepta
  `CloudTasksOidcGuard`) y audiencia igual a la URL.
- Reintentos: 3, duración máxima 0 s, retirada 30–300 s, 5 duplicaciones; plazo del intento 180 s
  (presupuesto de tiempo del despachador).
- Después del deploy: **Reanudar** y probar con "Forzar ejecución".

**Terraform**: fuera de alcance. Cuando se haga, migrar **toda** la infraestructura con
`terraform import` y no aplicar hasta que `terraform plan` diga "sin cambios" para cada recurso
importado.

## Costos

- **Cloud Scheduler**: por job, no por ejecución. US$0.10 por job cada 31 días; 3 jobs gratis por
  cuenta de facturación. Este es uno solo.
- **Cloud Tasks**: ~2 operaciones por evento (crear y entregar). Primer millón al mes gratis;
  después US$0.40 por millón.
- **Cloud Run** (`--cpu-throttling`, sin instancias mínimas): solo se cobra mientras atiende. El
  despachador cuesta ~10 s por llamada en el peor caso (arranque en frío) → ~7,200 vCPU-s al mes
  con 24 llamadas al día, ≈4% del nivel gratuito.

## Fases

### Fase 1 — Mecanismo + eventos internos de plataforma
- [ ] Tabla, enums, índices y migración (con `--create-only` y revisión del SQL).
- [ ] `CloudTasksService`: `scheduleTime` y cola configurable.
- [ ] Despachador (expiración, reclamo por lotes, encolado, huérfanos) y ejecutor.
- [ ] Migrar los `@Cron` de `cron-jobs.service.ts` y la purga de `audit.service.ts` a
      `PLATFORM_INTERNAL`.
- [ ] Retención: evento interno que purga `DONE`/`EXPIRED`/`FAILED` de más de 90 días.
- [ ] Pruebas: dos despachadores a la vez, edición con evento en cola, reintento en `RUNNING`,
      evento creado dentro de la ventana.
- [x] Crear la cola y el job (pausado) en la consola.
- [ ] Agregar las variables de entorno a `gateway.env.yaml`, desplegar, **reanudar** el job y
      forzar ejecución.

### Fase 2 — Cierre obligatorio de conversaciones
- [ ] Topes de plataforma para el cierre por inactividad (1 h a 30 días, 7 días por defecto);
      `inactivityHours = null` deja de significar "nunca".
- [ ] Un `PLATFORM_ENFORCED` por organización que reemplaza el cron de medianoche.
- [ ] Bloqueo de cierre con eventos pendientes (panel y cierre automático).

### Fase 3 — Eventos de conversación
- [ ] CRUD con controladores, límites y bitácora.
- [ ] Tools del agente con token de conversación.
- [ ] `Conversation.lastInboundAt` (con migración que lo llene a partir de los mensajes) y
      `WhatsAppTemplate.body`.
- [ ] Plantilla de eventos por workflow y herramienta `enviar_plantilla`.
- [ ] `AGENT_TURN`: candado de turno, entrada marcada como evento, modo normal o modo plantilla,
      turno sin respuesta = no enviar.
- [ ] Messenger: confirmar la regla con Meta, plantilla de utilidad por workflow y quitar el
      relleno en inglés del worker.
- [ ] UI.
- [ ] RGM: instrucciones de seguimiento en su prompt (ver abajo).

### Fase 4 — Eventos de workflow y organización
- [ ] Recurrencia, UI y límites.
- [ ] Decidir si `automation/cron-triggers` se migra aquí.

## RGM (primer cliente)

Instrucciones al agente, no reglas del sistema:
- Si el cliente deja de contestar a media conversación, programa un seguimiento.
- Cada uno a un plazo mayor que el anterior (por ejemplo 1, 3, 7, 14 y 30 días).
- Si al mes no contesta, no programa más.
- Si dice que no le interesa o ya se solicitó la cita, elimina los pendientes y no programa otros.

El calendario exacto lo confirma RGM. Fuera de la ventana de 24 h necesita plantillas aprobadas.

## Decisiones

Tomadas el 2026-11-25:

1. **Tolerancia** por evento, con mínimo 10 min, máximo 24 h y 2 h por defecto. Las acciones del
   sistema no caducan.
2. **Límites:** 3 pendientes por conversación, 1 h de separación, 1,000 caracteres de nota, cierre
   por inactividad de 1 h a 30 días (7 por defecto), horizonte de 1 mes.
3. **Cierre:** valor por workflow, acotado por la plataforma, ejecutado por un evento obligatorio
   por organización.
4. **Plantillas:** una sola por workflow y canal; el agente solo llena campos con
   `enviar_plantilla`; si no la llama, no se envía nada.
5. **Retención:** 90 días.
6. **Cola:** ver **Configuración en Google Cloud**.
7. **Configuración:** valores de plataforma en variables de entorno; límites por plan u
   organización en la base.

Pendientes:

- Confirmar la regla de Messenger fuera de la ventana en la documentación de Meta.
- RGM: calendario exacto de seguimientos y texto de su plantilla (requiere aprobación de Meta).
- Dónde se guarda la plantilla de eventos del workflow (config o columna).
