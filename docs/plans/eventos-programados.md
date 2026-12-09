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
- [x] Código de las fases 1, 2 y 3 implementado el 2026-11-25 (sin commitear).
- [x] 2026-11-26: se eliminaron **todos** los crons dentro del proceso (`platform/scheduling`, la
      purga de la bitácora y los `cron-triggers` con `SchedulerRegistry`) y la dependencia
      `@nestjs/schedule`. Sin interruptor: desde el deploy todo corre por eventos.
- [ ] Deploy: migración, variables, secreto, reanudar el job (ver **Para salir a producción**).

## Por qué

1. **Seguimiento de leads (RGM).** El cliente pidió que el agente retome a los prospectos que
   dejan de contestar. No es un caso aislado: un dentista necesita recordatorios de cita, y
   cualquier organización necesita reglas propias de cierre. Se diseña como **mecanismo de
   eventos**, no como "seguimientos".
2. **Hoy las tareas programadas no son confiables.** Todas viven dentro del proceso del gateway
   (`@nestjs/schedule`) y Cloud Run escala a cero: si no hay instancia encendida a la hora del
   cron, no corre.
   - `platform/scheduling/cron-jobs.service.ts` (ya eliminado): limpieza de verificaciones (cada hora), cierre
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
- Plantilla de eventos: **una sola** por canal, guardada en el `config` de la tool de eventos
  (ver **La tool de eventos**).

## Estados

| Estado | Significa | Siguiente |
|---|---|---|
| `PENDING` | Esperando su hora | El despachador o el encolado inmediato lo pasan a `QUEUED` |
| `QUEUED` | Ya hay una tarea en Cloud Tasks | Este estado es lo que impide que se vuelva a tomar |
| `RUNNING` | El ejecutor empezó | Si un reintento lo encuentra así, **no** reenvía: lo marca `FAILED` |
| `DONE` | Se ejecutó | Si es recurrente, se crea o reprograma la siguiente ocurrencia |
| `EXPIRED` | Llegó tarde o la conversación estaba cerrada o en HITL | Nunca se vuelve a ejecutar |
| `FAILED` | Error al ejecutar | Queda `lastError` para revisión |
| `PAUSED` | Evento de plataforma pausado desde el panel | El despachador lo salta; al reanudar sigue desde su siguiente ocurrencia |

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

**WhatsApp** (confirmado en la documentación de Meta, 2026-11-25)
- La ventana dura 24 h, la abre un mensaje **o una llamada** del cliente y cada uno la reinicia.
  Fuera de ella solo plantillas aprobadas, cobradas por mensaje entregado según su categoría.
- Si el cliente llegó por un anuncio de clic a WhatsApp, la ventana gratuita dura hasta 7 días. Por
  ahora se trata como 24 h (conservador).
- Desde el 1 de octubre de 2026, los mensajes de servicio se cobran después de los primeros 1,000
  por número al mes, y las plantillas de utilidad dentro de la ventana también se cobran. Afecta
  los costos de todos los clientes, no solo de los eventos.
- **Dentro de la ventana:** modo normal; el agente escribe libre.
- **Fuera de la ventana:** **modo plantilla**.
  - Cada workflow con WhatsApp define **una sola** plantilla para eventos. No hay nada que elegir.
  - El agente responde con `responder_evento({ enviar: true, campos })` o
    `{ enviar: false }`. Cualquier texto libre del turno se descarta.
  - Si la plantilla no tiene campos, igual responde `{ enviar: true }`: la decisión de enviar
    sigue siendo suya (por ejemplo, no envía si el cliente pidió que no le escriban).
  - El gateway valida plantilla activa, campos completos y largos, y la envía por el mismo camino
    que `send_bulk_whatsapp`. Si falla, el evento queda `FAILED` con el motivo. Si el workflow no
    tiene plantilla, `FAILED` "sin plantilla disponible".
  - En el historial se guarda el texto ya llenado (de `WhatsAppTemplate.body`), para que el agente
    sepa después qué se mandó.

**Messenger** (lo usa Autos)
- También tiene ventana de 24 h (hasta 7 días si el cliente llegó por un anuncio de clic a
  Messenger).
- Confirmado en la documentación de Meta (2026-11-25): fuera de la ventana existen los **mensajes
  de utilidad**, con plantilla aprobada, para pedidos, cuentas y **recordatorios de citas o
  eventos**, sin marketing; requieren el permiso `page_utility_messaging`. El marketing fuera de la
  ventana solo está disponible para proveedores tecnológicos con revisión de Meta y suscriptores
  que lo aceptaron: hoy no aplica.
- No confirmado: que las etiquetas de mensaje se hayan retirado (la página oficial no cargó su
  contenido). No se usan en este diseño.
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
- **Workflow desactivado:** no guarda nada de lo que llega mientras está apagado (ni del contacto
  ni lo que el equipo escribe desde la app), en ningún canal. Así esos mensajes no recorren el
  `autoCloseAt` y la conversación se cierra a su plazo aunque el equipo siga platicando con el
  contacto. Intervenir una conversación es lo contrario: el agente calla, pero el historial se
  lleva y sí cuenta para la inactividad.

## Límites

Se manejan como los demás límites del plan: el valor por plan en `PlanLimits`
(`packages/types/src/billing/subscriptions/plans.ts`) y el override por organización en un campo
`customMax…` de `Organization`, igual que `customMaxWorkflows` o `customMaxDatasets`. Para eventos:
`maxPendingEventsPerConversation` y `maxEventHorizonDays`.

**Por plan:** la tool es **exclusiva de los planes de pago**, todos con los mismos valores (3
pendientes por conversación, horizonte de 30 días). En el plan gratuito ambos valen `0`. En la
práctica nunca se usaría ahí (el plan gratuito no permite conversar con la IA), pero el `0` es una
barrera de seguridad por si un bug la dejara pasar: crear un evento se rechaza por límite.

**No hay horario de envío:** un evento sale a la hora para la que se programó, a cualquier hora
del día.

| Límite | Valor inicial | Override |
|---|---|---|
| Horizonte máximo de un evento | 1 mes | Sí, por organización con motivo |
| Eventos pendientes por conversación | 3 | Sí |
| Separación mínima entre eventos de una conversación | 1 hora | Sí |
| Largo máximo de la nota | 1,000 caracteres | No |
| Tolerancia de un evento | 10 min a 24 h; 2 h por defecto (variables de entorno) | Por evento, dentro del rango |
| Cierre por inactividad | 1 h a 30 días; 7 días por defecto (variables de entorno) | Por workflow, dentro del rango |
| Retención de eventos terminados | 90 días (variable de entorno) | No |
| Recurrencia en eventos de conversación | No permitida | No |

## La tool de eventos

Es una **tool especial del sistema**, como la de catálogos: una `TenantTool` de tipo
`scheduled_events`, vinculada al workflow y **asignada por agente** en `agents.<x>.tools`.
**Es opcional:** un agente sin la tool no puede crear eventos, y una organización que no quiere
seguimientos simplemente no se la asigna. Toda la lógica de eventos vive en esta tool, para que
cualquier cambio se haga en un solo lugar.

**Funciones en turnos normales:** `listar_eventos`, `crear_evento`, `editar_evento`,
`eliminar_evento`.
- Alcance fijo a la conversación en curso: el ID lo pone el gateway en un token firmado, igual que
  `INTERVENTION_TOKEN_SECRET` en la HITL. El agente **nunca** lo recibe como argumento.
- Respetan los mismos límites que la API.

**Función en turnos de evento:** `responder_evento`, el **único punto de salida** cuando un evento
despierta al agente.
- `{ enviar: false }` → no se manda nada.
- Ventana abierta → `{ enviar: true, texto }`.
- Ventana cerrada → `{ enviar: true, campos }` para llenar la plantilla.
- La tool le indica al agente el modo según el canal ("contesta libre" o "solo plantilla, llena
  estos campos"). Todo texto fuera de la tool se descarta.
- Solo existe en turnos de evento. En una conversación normal no hay opción de "no contestar":
  todo sigue igual.

**Plantillas:** se relacionan con la tool. Su `config` guarda una plantilla por canal, por ejemplo
`{ "whatsapp": "<templateId>", "messenger": "<templateId>" }`. Así quedan dos relaciones:
plantilla↔número (la que ya existe en `WhatsAppTemplate`) y plantilla↔tool de eventos. Al guardar
se valida que la plantilla pertenezca al número del workflow.

**Eventos pendientes en el contexto del agente.** El historial que vuelve de la base solo trae
texto de cliente y asistente: las llamadas a tools de turnos anteriores **no se guardan**. Sin
ayuda, el agente no sabría que ya creó un evento y tendría que llamar a `listar_eventos` en cada
turno. Cómo se resuelve:

1. **Dónde vive:** en `scheduled_events`, siempre, sin importar quién lo creó (agente o persona).
   No se guarda en el historial.
2. **Quién lo lee:** al armar cada ejecución, el gateway ya enriquece las tool instances (token del
   catálogo, token de la HITL). Para la instancia `scheduled_events` agrega, además del token de la
   conversación, **todos** los eventos `PENDING`/`QUEUED` de esa conversación (consulta por el
   índice `(conversationId, status)`). No hay un tope fijo en el código: la cantidad está acotada
   por el límite de pendientes por conversación de la organización (3 por defecto), así que si a
   una organización se le sube a 10, el agente recibe los 10 sin tocar nada más. Con notas de hasta
   1,000 caracteres el peor caso sigue siendo chico (~300 tokens por evento). Solo ocurre si algún
   agente tiene la tool.
3. **Cómo lo ve el agente:** el motor, solo para agentes con la tool, agrega un bloque al **final
   del system prompt**, junto al de fecha y hora (`build_time_context`), con la hora ya calculada
   en la zona de la organización para que el modelo no haga aritmética:

   ```
   EVENTOS PROGRAMADOS DE ESTA CONVERSACIÓN:
   - martes 25 nov, 17:00 (en 2 h 40 min) — nota: "seguimiento 1 de 5"
   ```

   Si no hay ninguno: "Ninguno". Va al final para no romper la caché del prefijo.
4. **Por qué no guardar las tool calls en el historial:** engordaría el contexto y quedaría
   desactualizado si una persona edita o borra el evento desde el panel. Leer la tabla en cada
   turno siempre refleja el estado real.

**UI:** sección propia por workflow, como "Catálogos": eventos y plantilla por canal.

## Reglas por canal

Las define el proveedor de cada canal, no nosotros. Viven en un archivo de configuración tipado
(`channel-policies.ts` en el gateway) para que el compilador valide cada regla y un canal nuevo
sea solo una entrada más. Cada canal declara cuánto dura su ventana, qué la abre y qué se permite
fuera de ella.

| Canal | Ventana | Fuera de la ventana |
|---|---|---|
| `WHATSAPP` | 24 h desde el último mensaje o llamada del cliente | Solo la plantilla del workflow |
| `MESSENGER` | 24 h desde el último mensaje del cliente | Solo plantilla de utilidad, solo para recordatorios. Un seguimiento de ventas caduca |
| `DASHBOARD`, `WEB`, `API` | Sin ventana | El mensaje se guarda en la conversación y aparece cuando el usuario la abra (sin push por ahora) |

Los eventos funcionan en **cualquier canal con una conversación iniciada**. Ejemplo: alguien usa
el panel como chat interno y pide "recuérdame en una hora…"; a la hora la IA escribe en esa
conversación. Las notificaciones push se resuelven después.

## API y UI

- **Controladores** `user-ui` (organización), `admin` (super admin, incluye internos) e
  `internal` (despacho y ejecución).
- **Permisos en el panel:** `OWNER` y `ADMIN` ven, crean, editan y borran. `VIEWER` solo ve (igual
  que ve las conversaciones).
- **UI**: lista de eventos por conversación, workflow y organización, con creación, edición,
  eliminación, notas y estado. Mensaje de error al intentar cerrar una conversación con eventos.
- **Bitácora**: crear, editar, eliminar y cada ejecución (`DONE`, `EXPIRED`, `FAILED`). Una falla
  solo va a la bitácora: el cliente no tiene que resolver problemas de plantillas, que son
  responsabilidad de la plataforma.

## Cobro

- **Cada ejecución se cobra igual**, venga de un mensaje o de un evento: según la categoría del
  workflow. Un turno de evento es una ejecución más.
- **Las plantillas las absorbe la plataforma**: el cliente no paga aparte lo que cobra Meta.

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
- [x] Tabla, enums, índices y migración `20261125120000_scheduled_events` (validada en local).
- [x] `CloudTasksService`: `scheduleTime` y cola configurable.
- [x] Despachador (expiración, reclamo por lotes, encolado, huérfanos) y ejecutor.
- [x] El código de cada acción de plataforma vive en
      `automation/scheduled-events/actions/platform-maintenance.actions.ts`, sin cron; lo ejecutan
      los eventos `PLATFORM_INTERNAL`. La purga de la bitácora, igual.
- [x] Panel de super admin "Eventos de plataforma" (`/admin/eventos`): los eventos de plataforma
      con su acción fija; se edita el horario (cron y zona), se pausan y se reanudan (estado
      `PAUSED`, el despachador los salta). El cierre obligatorio por organización se muestra pero no
      se pausa. Una acción nueva necesita código: se agrega a `actions/` y a
      `PLATFORM_INTERNAL_EVENTS`, y el despachador la da de alta.
- [x] Retención: evento interno que purga `DONE`/`EXPIRED`/`FAILED` de más de 90 días.
- [x] Pruebas unitarias (servicio, ejecutor, turno de agente, reglas por canal, fechas) y
      verificación del SQL del despachador contra Postgres local.
- [x] Crear la cola y el job (pausado) en la consola.
- [ ] Agregar las variables de entorno a `gateway.env.yaml`, desplegar, **reanudar** el job y
      forzar ejecución.

### Fase 2 — Cierre obligatorio de conversaciones
- [x] Topes de plataforma para el cierre por inactividad (1 h a 30 días, 7 días por defecto);
      `inactivityHours = null` deja de significar "nunca".
- [x] Un `PLATFORM_ENFORCED` por organización que reemplaza el cron de medianoche.
- [x] Bloqueo de cierre con eventos pendientes (panel y cierre automático). Bloquear un contacto
      sí elimina los eventos de sus conversaciones.

### Fase 3 — Eventos de conversación
- [x] CRUD con controladores, límites y bitácora.
- [x] Tool especial `scheduled_events` (asignación por agente, token de conversación, plantilla
      por canal en su `config`) y `responder_evento` solo en turnos de evento.
- [x] Bloque de eventos pendientes en el contexto de agentes con la tool (grafos `pipeline`).
- [x] `channel-policies.ts` con las reglas por canal.
- [x] `Conversation.lastInboundAt` (con migración que lo llene a partir de los mensajes) y
      `WhatsAppTemplate.body`.
- [x] Validación de la plantilla contra el número del workflow.
- [x] `AGENT_TURN`: candado de turno, entrada marcada como evento, modo normal o modo plantilla,
      turno sin respuesta = no enviar.
- [ ] **Messenger (no olvidar):** solicitar el permiso `page_utility_messaging`, plantilla de
      utilidad por canal y quitar el relleno en inglés del worker.
- [x] UI de la organización: botón "Eventos" en la conversación (ver, programar, editar,
      eliminar) y aviso al intentar cerrar con eventos.
- [x] UI de super admin: pestaña "Eventos" del editor de workflow (alta de la tool, a qué agentes
      está asignada, plantilla de WhatsApp, eventos del workflow y "Correr despachador") y campo
      "Texto de la plantilla" en las plantillas de WhatsApp de la organización.
- [ ] RGM: instrucciones de seguimiento en su prompt (ver abajo).

### Fase 4 — Eventos de workflow y organización
- [ ] Recurrencia, UI y límites.
- [x] `automation/cron-triggers` migrado: cada trigger activo es un evento recurrente de nivel
      `WORKFLOW` (`RUN_CRON_TRIGGER`, `systemKey` `cron-trigger:<id>`); el despachador repara los que
      falten. Misma API.

## RGM (primer cliente)

Su agente tiene la tool de eventos. El calendario va **en su prompt**, no en el sistema. Reglas
confirmadas por el usuario el 2026-12-04:

| Paso | Cuándo | Ventana | Qué se manda | Nota del evento |
|---|---|---|---|---|
| 1 | 3 h después del último mensaje del cliente | Abierta | Texto libre | `seguimiento 1 de 5 (3 h)` |
| 2 | 20 h 55 min después del paso 1 | Abierta | Texto libre | `seguimiento 2 de 5 (1 día)` |
| 3 | 1 semana después del paso 2 | Cerrada | Plantilla | `seguimiento 3 de 5 (1 semana)` |
| 4 | 30 días después del paso 3 | Cerrada | Plantilla | `seguimiento 4 de 5 (1 mes)` |
| 5 | 30 días después del paso 4 | Cerrada | Plantilla | `seguimiento 5 de 5 (último)` |
| Fin | Tras el paso 5 | — | — | No programa más |

**El paso 2 cae 5 minutos antes de que cierre la ventana** para salir como mensaje normal y no
como plantilla. El paso 1 sale a más tardar 3 h después del último mensaje del cliente, así que
20 h 55 min después de él siempre queda dentro de las 24 h. Si por un retraso la ventana ya cerró,
el ejecutor lo manda en modo plantilla: se cobra, pero no se pierde.

**Cada seguimiento agenda el siguiente.** Al despertar por un evento, el agente lee la nota para
saber en qué paso va; si manda el mensaje, programa el paso siguiente con su nota. La nota dice el
paso y, en pocas palabras, en qué quedó la conversación (línea, qué faltaba).

**Solo la falta de respuesta hace avanzar el calendario.** Siempre que el cliente escribe, el
seguimiento vuelve al paso 1 (3 h), sin importar en qué paso iba. Para no llamar a la tool en cada
mensaje, hay una tolerancia: si el pendiente ya es un paso 1 que cae a más de 1 h, se deja como
está (queda entre 1 y 3 h, nunca más lejos). Si cae a 1 h o menos, o es un paso largo (2 a 5), se
mueve a 3 h desde ahora con la nota del paso 1.

**Solo se da seguimiento cuando hay algo que seguir:** un prospecto que sigue en el filtro o va
hacia la cita. Si dice que no le interesa, no califica o ya solicitó la cita, el agente elimina el
pendiente y no programa otro.

**Costo:** Meta clasifica un seguimiento de ventas como plantilla de **marketing** y cobra cada
plantilla entregada. Un lead que nunca contesta cuesta 3 plantillas (pasos 3 a 5). RGM debe saberlo
y aprobar el texto de su plantilla con Meta.

**Citas con Google Calendar (confirmado el 2026-12-04):** además del aviso por WhatsApp al asesor,
el agente revisa disponibilidad y crea la cita en el calendario. Bloques de 1 hora (una cita a las
13:00 ocupa de 13:00 a 14:00; la siguiente puede ser a las 14:00), dentro del horario de atención
(lunes a viernes de 9:00 a 17:30, así que la última cita empieza a las 16:30). El horario no viene en
la página de RGM: es el que dio el cliente. La cita se sigue diciendo **solicitada**. El agente usa
las seis funciones de la tool (revisar, listar, ver detalle, crear, editar y eliminar) y el prompt
lo acota: del calendario solo dice espacios libres, y solo edita o elimina la cita de su
conversación (título con el WhatsApp del cliente, descripción con la referencia de la
conversación). Por ahora eso depende solo del modelo; RGM casi no usa ese calendario.

## Para salir a producción

1. Aplicar la migración `20261125120000_scheduled_events` a mano (ver CLAUDE.md) y registrarla en
   `_prisma_migrations`.
2. Crear el secreto `EVENTS_TOKEN_SECRET` en Secret Manager y agregarlo a `--set-secrets` del
   gateway. Sin él la tool de eventos no se ofrece (no falla nada).
3. Variables del gateway, solo si se quieren valores distintos a los de por defecto: `GCP_EVENTS_QUEUE`, `EVENTS_DISPATCH_WINDOW_MINUTES`,
   `EVENTS_TOLERANCE_MIN_MINUTES`/`MAX`/`DEFAULT`, `EVENTS_MIN_SEPARATION_MINUTES`,
   `EVENTS_MAX_NOTE_LENGTH`, `EVENTS_RETENTION_DAYS`, `CONVERSATION_INACTIVITY_MIN_HOURS`/`MAX`/
   `DEFAULT`. Los valores por defecto están en `scheduled-events.settings.ts`.
4. Desplegar gateway y servicio de agentes, **reanudar** el job y "Forzar ejecución".
5. Por workflow que use eventos, en la pestaña "Eventos" del editor de workflow: dar de alta la
   tool, agregar su id al `tools` del agente, ajustar su prompt y, si usa WhatsApp, elegir la
   plantilla (antes hay que capturar su texto en las plantillas de la organización).

**Desde el deploy, las limpiezas, el CFDI, la purga de la bitácora, el cierre de conversaciones y
los cron triggers dependen del job de Cloud Scheduler.** Si está pausado, no corre nada de eso.

## Decisiones

Tomadas el 2026-11-25:

1. **Tolerancia** por evento, con mínimo 10 min, máximo 24 h y 2 h por defecto. Las acciones del
   sistema no caducan.
2. **Límites:** 3 pendientes por conversación, 1 h de separación, 1,000 caracteres de nota, cierre
   por inactividad de 1 h a 30 días (7 por defecto), horizonte de 1 mes.
3. **Cierre:** valor por workflow, acotado por la plataforma, ejecutado por un evento obligatorio
   por organización.
4. **Plantillas:** una sola por canal, guardada en la tool de eventos; el agente responde con
   `responder_evento`, que permite no enviar nada.
5. **Retención:** 90 días.
6. **Cola:** ver **Configuración en Google Cloud**.
7. **Configuración:** valores de plataforma en variables de entorno; límites por plan u
   organización en la base; reglas por canal en `channel-policies.ts`.
8. **La tool es opcional por agente** y concentra toda la lógica de eventos.
9. **Eventos en cualquier canal con conversación iniciada**, incluido el panel.
10. **RGM:** calendario 3 h / día / semana / mes / mes en su prompt, con un solo seguimiento
    pendiente que no se mueve en cada mensaje.

11. **Sin horario de envío.** Los eventos salen a su hora, a cualquier hora del día.
12. **Permisos:** `OWNER`/`ADMIN` todo; `VIEWER` solo ver.
13. **Cobro:** una ejecución por turno de evento según la categoría del workflow; la plataforma
    absorbe el costo de las plantillas.
14. **Fallas:** a la bitácora.
15. **RGM:** seguimiento a 3 h confirmado; su plantilla la gestiona la plataforma.
16. **Planes:** solo planes de pago, todos con 3 pendientes y 30 días; el gratuito en `0`.

Pendientes:

- Messenger: permiso `page_utility_messaging` (para Autos).

Relacionado, fuera de este plan:

- **Errores de plataforma en el panel de super admin.** Una sección que guarde los errores de
  todas las organizaciones (qué falló y en qué organización, sin datos de quién), con más
  retención que los logs y filtros, para estudiarlos sin leer logs cada hora. Los eventos `FAILED`
  serían de los primeros en reportarse ahí. Merece su propio plan.

Al terminar la implementación:

- **Crear el secreto `EVENTS_TOKEN_SECRET`** en Secret Manager y agregarlo a `--set-secrets` del
  gateway (y a donde el motor lo necesite), igual que `INTERVENTION_TOKEN_SECRET`.
