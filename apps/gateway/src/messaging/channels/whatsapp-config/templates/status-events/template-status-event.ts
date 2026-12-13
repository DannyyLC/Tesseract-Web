import { MetaWebhookPayload, MetaWebhookValue } from '../../dto';

/**
 * Un cambio de estado o de categoría de una plantilla, venga de Meta o de YCloud, ya en una sola
 * forma. Se identifica la plantilla por `externalId` (el id de Meta) o, si no viene, por nombre +
 * idioma dentro de la WABA.
 */
export type TemplateStatusEvent =
  | (TemplateEventBase & {
      kind: 'status';
      /** Estado a guardar, como lo devuelve la API de plantillas (`APPROVED`, `REJECTED`…). */
      status: string;
      rejectionReason: string | null;
      category: string | null;
    })
  | (TemplateEventBase & { kind: 'category'; category: string })
  /**
   * Algo que conviene saber pero que no cambia el estado guardado: `FLAGGED` (calidad baja, en
   * riesgo de pausa), `UNARCHIVED` (vuelve a un estado anterior que el evento no dice) o el aviso
   * de que Meta va a recategorizarla.
   */
  | (TemplateEventBase & { kind: 'notice'; notice: string });

interface TemplateEventBase {
  provider: 'meta' | 'ycloud';
  wabaId: string;
  externalId: string | null;
  name: string;
  language: string;
  /** Cuándo ocurrió según el proveedor; sirve para descartar un evento viejo que llega tarde. */
  occurredAt: Date;
  /** El evento tal como lo nombró el proveedor (`REINSTATED`, `PENDING_DELETION`…), para el log. */
  providerEvent: string;
}

export const META_TEMPLATE_STATUS_FIELD = 'message_template_status_update';
export const META_TEMPLATE_CATEGORY_FIELD = 'template_category_update';
const META_TEMPLATE_FIELDS = new Set([META_TEMPLATE_STATUS_FIELD, META_TEMPLATE_CATEGORY_FIELD]);

export const YCLOUD_TEMPLATE_REVIEWED = 'whatsapp.template.reviewed';
export const YCLOUD_TEMPLATE_CATEGORY_UPDATED = 'whatsapp.template.category_updated';

/**
 * Eventos de Meta que traen el estado nuevo de la plantilla. `REINSTATED` es volver a aprobada y
 * `PENDING_DELETION` es como la lista la API mientras se borra. Los que no están (`LOCKED`,
 * `LIMIT_EXCEEDED`) no cambian el estado.
 */
const META_STATUS_BY_EVENT: Record<string, string> = {
  APPROVED: 'APPROVED',
  REINSTATED: 'APPROVED',
  PENDING: 'PENDING',
  REJECTED: 'REJECTED',
  IN_APPEAL: 'IN_APPEAL',
  PAUSED: 'PAUSED',
  DISABLED: 'DISABLED',
  ARCHIVED: 'ARCHIVED',
  DELETED: 'DELETED',
  PENDING_DELETION: 'PENDING_DELETION',
};

/** Avisos sin cambio de estado (ver `TemplateStatusEvent`). */
const NOTICE_EVENTS = new Set(['FLAGGED', 'UNARCHIVED']);

// ─── Meta ─────────────────────────────────────────────────────────────

/** ¿Trae el webhook de Meta algún cambio de plantilla? */
export function hasMetaTemplateChanges(payload: MetaWebhookPayload): boolean {
  return (payload?.entry ?? []).some((entry) =>
    (entry.changes ?? []).some((change) => META_TEMPLATE_FIELDS.has(change.field)),
  );
}

/** ¿Trae algo más que cambios de plantilla (mensajes, echoes, acuses)? */
export function hasMetaNonTemplateChanges(payload: MetaWebhookPayload): boolean {
  return (payload?.entry ?? []).some((entry) =>
    (entry.changes ?? []).some((change) => !META_TEMPLATE_FIELDS.has(change.field)),
  );
}

/**
 * Los cambios de plantilla de un webhook de Meta (`object = whatsapp_business_account`, la WABA en
 * `entry[].id`). Lo que no se reconoce se descarta; el webhook de mensajes sigue por su camino.
 */
export function parseMetaTemplateEvents(payload: MetaWebhookPayload): TemplateStatusEvent[] {
  if (payload?.object !== 'whatsapp_business_account') return [];

  const events: TemplateStatusEvent[] = [];
  for (const entry of payload.entry ?? []) {
    const wabaId = entry.id?.trim();
    if (!wabaId) continue;
    const occurredAt = fromUnixSeconds(entry.time);

    for (const change of entry.changes ?? []) {
      const value: MetaWebhookValue = change.value ?? {};
      const name = value.message_template_name?.trim();
      const language = normalizeLanguage(value.message_template_language);
      if (!name || !language) continue;
      const base = {
        provider: 'meta' as const,
        wabaId,
        externalId: value.message_template_id != null ? String(value.message_template_id) : null,
        name,
        language,
        occurredAt,
      };

      if (change.field === META_TEMPLATE_STATUS_FIELD) {
        const providerEvent = value.event?.toUpperCase() ?? '';
        const status = META_STATUS_BY_EVENT[providerEvent];
        if (status) {
          events.push({
            ...base,
            kind: 'status',
            providerEvent,
            status,
            rejectionReason: reasonOf(value.reason),
            category: value.message_template_category?.toUpperCase() ?? null,
          });
        } else if (NOTICE_EVENTS.has(providerEvent)) {
          events.push({ ...base, kind: 'notice', providerEvent, notice: providerEvent });
        }
      } else if (change.field === META_TEMPLATE_CATEGORY_FIELD) {
        if (value.correct_category) {
          // Aviso de recategorización en 24 h: aquí `new_category` es la categoría *actual*.
          events.push({
            ...base,
            kind: 'notice',
            providerEvent: 'CATEGORY_CHANGE_SCHEDULED',
            notice: `CATEGORY_CHANGE_SCHEDULED:${value.correct_category.toUpperCase()}`,
          });
        } else if (value.new_category) {
          events.push({
            ...base,
            kind: 'category',
            providerEvent: 'CATEGORY_UPDATED',
            category: value.new_category.toUpperCase(),
          });
        }
      }
    }
  }
  return events;
}

/** Llave de deduplicación de un cambio de Meta: Meta no manda id de evento y reintenta hasta 7 días. */
export function metaTemplateEventKey(event: TemplateStatusEvent): string {
  const template = event.externalId ?? `${event.name}:${event.language}`;
  const detail =
    event.kind === 'status' ? event.status : event.kind === 'category' ? event.category : event.notice;
  return `template:${event.wabaId}:${template}:${event.providerEvent}:${detail}:${event.occurredAt.getTime()}`;
}

// ─── YCloud ───────────────────────────────────────────────────────────

/** `whatsapp.template.reviewed` / `whatsapp.template.category_updated`. Solo lo que se lee. */
export interface YCloudTemplateEvent {
  id: string;
  type: typeof YCLOUD_TEMPLATE_REVIEWED | typeof YCLOUD_TEMPLATE_CATEGORY_UPDATED;
  createTime?: string;
  whatsappTemplate?: {
    wabaId?: string;
    officialTemplateId?: string;
    name?: string;
    language?: string;
    category?: string;
    previousCategory?: string | null;
    status?: string;
    reason?: string | null;
    statusUpdateEvent?: string;
    updateTime?: string;
  };
}

export function isYCloudTemplateEvent(body: unknown): body is YCloudTemplateEvent {
  const type = (body as { type?: unknown } | null)?.type;
  return type === YCLOUD_TEMPLATE_REVIEWED || type === YCLOUD_TEMPLATE_CATEGORY_UPDATED;
}

/**
 * YCloud manda el estado resultante en `status` y lo que pasó en `statusUpdateEvent`: no siempre
 * coinciden (un `FLAGGED` sigue `APPROVED`, un `PENDING_DELETION` queda `DELETED`). Se guarda
 * `status`; `FLAGGED` y `UNARCHIVED` se avisan además.
 */
export function parseYCloudTemplateEvent(body: YCloudTemplateEvent): TemplateStatusEvent | null {
  const template = body.whatsappTemplate;
  const wabaId = template?.wabaId?.trim();
  const name = template?.name?.trim();
  const language = normalizeLanguage(template?.language);
  if (!wabaId || !name || !language) return null;

  const base = {
    provider: 'ycloud' as const,
    wabaId,
    externalId: template?.officialTemplateId?.trim() || null,
    name,
    language,
    occurredAt: fromIso(template?.updateTime) ?? fromIso(body.createTime) ?? new Date(),
  };

  if (body.type === YCLOUD_TEMPLATE_CATEGORY_UPDATED) {
    const category = template?.category?.toUpperCase();
    return category
      ? { ...base, kind: 'category', providerEvent: 'CATEGORY_UPDATED', category }
      : null;
  }

  const providerEvent = template?.statusUpdateEvent?.toUpperCase() ?? '';
  const status = template?.status?.toUpperCase();
  if (NOTICE_EVENTS.has(providerEvent)) {
    return { ...base, kind: 'notice', providerEvent, notice: providerEvent };
  }
  if (!status) return null;
  return {
    ...base,
    kind: 'status',
    providerEvent: providerEvent || status,
    status,
    rejectionReason: reasonOf(template?.reason),
    category: template?.category?.toUpperCase() ?? null,
  };
}

// ─── Comunes ──────────────────────────────────────────────────────────

/**
 * La API de plantillas usa `en_US` y el webhook de Meta manda `en-US`: sin esto, la búsqueda por
 * nombre + idioma no encontraría la plantilla guardada.
 */
export function normalizeLanguage(language: string | undefined): string | null {
  const value = language?.trim().replace('-', '_');
  return value || null;
}

/** `NONE` (y `null`, al programarse el borrado) es "sin motivo". */
function reasonOf(reason: string | null | undefined): string | null {
  const value = reason?.trim();
  return value && value.toUpperCase() !== 'NONE' ? value : null;
}

function fromUnixSeconds(seconds: number | undefined): Date {
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0
    ? new Date(seconds * 1000)
    : new Date();
}

function fromIso(value: string | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
