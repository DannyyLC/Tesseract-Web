import {
  WhatsAppTemplateParameterFormat,
  WhatsAppTemplateUnsupportedReason,
} from '@tesseract/types';

/**
 * Una plantilla tal como la devuelven Meta (`GET /{waba}/message_templates`) o YCloud
 * (`GET /whatsapp/templates`). YCloud replica la forma de la Cloud API, así que una sola
 * normalización sirve para los dos. Todo es opcional: es lo que llega de afuera.
 */
export interface RawRemoteTemplate {
  /** Meta. */
  id?: string;
  /** YCloud: el id que le asignó Meta. */
  officialTemplateId?: string;
  name?: string;
  language?: string;
  status?: string;
  category?: string;
  /** Solo Meta. YCloud no lo trae: se deduce del texto. */
  parameter_format?: string;
  components?: RawTemplateComponent[];
  /** Meta: motivo del rechazo (`NONE` si no hay). */
  rejected_reason?: string;
  /** YCloud: motivo del rechazo. */
  reason?: string;
  /** YCloud: cuándo se creó. Meta no da la fecha al listar. */
  createTime?: string;
}

export interface RawTemplateComponent {
  type?: string;
  format?: string;
  text?: string;
  buttons?: { type?: string; text?: string; url?: string }[];
}

/** Lo que la importación necesita de una plantilla remota. */
export interface RemoteTemplate {
  externalId: string | null;
  name: string;
  language: string;
  status: string;
  category: string | null;
  parameterFormat: WhatsAppTemplateParameterFormat;
  /** Texto del cuerpo con sus placeholders tal cual. */
  body: string | null;
  /**
   * Nombres de las variables del cuerpo, en orden. `NAMED`: los de Meta, que son los que viajan
   * como `parameter_name`. `POSITIONAL`: `variable_1…n`, para que el equipo los renombre.
   */
  bodyVariables: string[];
  unsupportedReason: WhatsAppTemplateUnsupportedReason | null;
  /** Formato del header (`TEXT`, `IMAGE`…), o `null` si no tiene. */
  headerFormat: string | null;
  /** Los componentes tal cual vienen: hacen falta para editarla en Meta. */
  components: RawTemplateComponent[];
  rejectionReason: string | null;
  /** Solo YCloud trae la fecha de creación. */
  submittedAt: Date | null;
}

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

/** Componentes que el envío arma: el cuerpo con variables de texto y lo que es fijo. */
const SUPPORTED_COMPONENTS = new Set(['HEADER', 'BODY', 'FOOTER', 'BUTTONS']);

/** Botones que no necesitan parámetros al enviar (si su URL es fija). */
const SUPPORTED_BUTTONS = new Set(['QUICK_REPLY', 'URL', 'PHONE_NUMBER']);

/** Los placeholders de un texto, en orden de aparición y sin repetir. */
function placeholdersOf(text: string | undefined): string[] {
  if (!text) return [];
  const seen = new Set<string>();
  for (const match of text.matchAll(PLACEHOLDER)) seen.add(match[1]);
  return [...seen];
}

function isPositional(names: string[]): boolean {
  return names.every((name) => /^\d+$/.test(name));
}

function componentOf(raw: RawRemoteTemplate, type: string): RawTemplateComponent | undefined {
  return raw.components?.find((component) => component.type?.toUpperCase() === type);
}

/**
 * Por qué el envío no sabría armar esta plantilla. El envío llena variables de texto del cuerpo y
 * la imagen del header (`BaseWBTransporter.buildTemplateComponents` y `send_bulk_whatsapp`): todo
 * lo que pida otro parámetro haría que Meta rechace el mensaje.
 */
function unsupportedReasonOf(raw: RawRemoteTemplate): WhatsAppTemplateUnsupportedReason | null {
  if (raw.category?.toUpperCase() === 'AUTHENTICATION') return 'authentication';

  for (const component of raw.components ?? []) {
    const type = component.type?.toUpperCase() ?? '';
    if (!SUPPORTED_COMPONENTS.has(type)) return 'component_type';

    if (type === 'HEADER') {
      const format = component.format?.toUpperCase() ?? 'TEXT';
      // Una `IMAGE` se envía con la imagen guardada o la del envío (ver `templateNotSendableReason`).
      if (format !== 'TEXT' && format !== 'IMAGE') return 'header_media';
      if (placeholdersOf(component.text).length > 0) return 'header_variables';
    }

    if (type === 'BUTTONS') {
      for (const button of component.buttons ?? []) {
        if (!SUPPORTED_BUTTONS.has(button.type?.toUpperCase() ?? '')) return 'button_type';
        if (placeholdersOf(button.url).length > 0) return 'button_variables';
      }
    }
  }
  return null;
}

/**
 * `null` si a la plantilla le falta lo que la identifica (nombre o idioma): sin eso no hay con qué
 * empatarla ni cómo enviarla, así que se ignora.
 */
export function normalizeRemoteTemplate(raw: RawRemoteTemplate): RemoteTemplate | null {
  const name = raw.name?.trim();
  const language = raw.language?.trim();
  if (!name || !language) return null;

  const body = componentOf(raw, 'BODY')?.text ?? null;
  const placeholders = placeholdersOf(body ?? undefined);

  const declared = raw.parameter_format?.toUpperCase();
  const parameterFormat: WhatsAppTemplateParameterFormat =
    declared === 'NAMED' || declared === 'POSITIONAL'
      ? declared
      : isPositional(placeholders)
        ? 'POSITIONAL'
        : 'NAMED';

  // Posicionales: Meta exige {{1}}…{{n}} seguidos, así que cuántas hay es el mayor índice.
  const bodyVariables =
    parameterFormat === 'NAMED'
      ? placeholders
      : Array.from(
          { length: Math.max(0, ...placeholders.map(Number).filter(Number.isFinite)) },
          (_, index) => `variable_${index + 1}`,
        );

  return {
    externalId: raw.id ?? raw.officialTemplateId ?? null,
    name,
    language,
    status: raw.status?.toUpperCase() ?? 'UNKNOWN',
    category: raw.category?.toUpperCase() ?? null,
    parameterFormat,
    body,
    bodyVariables,
    unsupportedReason: unsupportedReasonOf(raw),
    headerFormat: componentOf(raw, 'HEADER')?.format?.toUpperCase() ?? null,
    components: raw.components ?? [],
    rejectionReason: rejectionReasonOf(raw),
    submittedAt: dateOf(raw.createTime),
  };
}

/** `NONE` es como Meta dice "sin motivo". */
function rejectionReasonOf(raw: RawRemoteTemplate): string | null {
  const reason = (raw.rejected_reason ?? raw.reason)?.trim();
  return reason && reason.toUpperCase() !== 'NONE' ? reason : null;
}

function dateOf(value: string | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
