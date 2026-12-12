import {
  TEMPLATE_DRAFT_CATEGORIES,
  type TemplateDraftButton,
  type TemplateDraftCategory,
  type TemplateDraftHeaderFormat,
  type WhatsAppTemplateDraft,
} from './template-draft';

/**
 * Editar una plantilla en Meta/YCloud: cuándo se puede y cómo se vuelve a armar el borrador a partir
 * de lo guardado. Lo comparten el panel (mostrar el botón, precargar el formulario) y el gateway
 * (rechazar lo que no se puede).
 */

/** Meta y YCloud solo editan estas; una editada vuelve a revisión. */
export const TEMPLATE_EDITABLE_STATUSES = ['APPROVED', 'REJECTED', 'PAUSED'] as const;

export type TemplateEditBlock =
  /** En revisión, deshabilitada, archivada o sin estado. */
  | 'status'
  /** Con variables por nombre: aquí solo se crean y editan posicionales. */
  | 'named'
  /** Tiene algo que el formulario no sabe armar (header con video, carrusel…). */
  | 'unsupported'
  /** Sin componentes guardados: capturada a mano, hay que importarla primero. */
  | 'no_components'
  /** Meta edita por id de plantilla; sin él, hay que importarla primero. */
  | 'no_external_id';

export interface EditableTemplateFields {
  name: string;
  language: string;
  category: string | null;
  displayName: string | null;
  status: string | null;
  parameterFormat: string | null;
  unsupportedReason: string | null;
  externalId: string | null;
  components: unknown;
  variables: unknown;
  /** La imagen guardada de una plantilla con header `IMAGE`, si ya tiene. */
  headerImageId?: string | null;
}

/** Por qué no se puede editar en el proveedor, o `null` si se puede. */
export function templateEditBlockReason(
  template: EditableTemplateFields,
  provider: string,
): TemplateEditBlock | null {
  if (!(TEMPLATE_EDITABLE_STATUSES as readonly string[]).includes(template.status ?? '')) return 'status';
  if (template.parameterFormat === 'NAMED') return 'named';
  if (template.unsupportedReason) return 'unsupported';
  if (!Array.isArray(template.components) || template.components.length === 0) return 'no_components';
  if (provider === 'meta' && !template.externalId) return 'no_external_id';
  const draft = draftFromTemplate(template);
  if (!draft) return 'unsupported';
  // Editar vuelve a mandar la imagen de ejemplo, y eso solo se sabe hacer por YCloud.
  if (draft.headerFormat === 'IMAGE' && provider !== 'ycloud') return 'unsupported';
  return null;
}

interface StoredComponent {
  type?: string;
  format?: string;
  text?: string;
  example?: { body_text?: unknown };
  buttons?: { type?: string; text?: string; url?: string; phone_number?: string }[];
}

/**
 * El borrador equivalente a lo guardado: componentes tal como los dio Meta (o como se crearon aquí)
 * y los nombres de variable del equipo. `null` si algo no cabe en el formulario.
 */
export function draftFromTemplate(template: EditableTemplateFields): WhatsAppTemplateDraft | null {
  if (!Array.isArray(template.components)) return null;
  const components = template.components as StoredComponent[];

  let headerFormat: TemplateDraftHeaderFormat | undefined;
  let header: string | undefined;
  let body: string | undefined;
  let examples: string[] = [];
  let footer: string | undefined;
  let buttons: TemplateDraftButton[] = [];

  for (const component of components) {
    switch (component.type?.toUpperCase()) {
      case 'HEADER': {
        const format = (component.format ?? 'TEXT').toUpperCase();
        // La imagen no se lee de aquí: el ejemplo que guarda Meta es un enlace suyo que caduca. Se
        // usa la imagen guardada (`headerImageId`); si no hay, el formulario pide subir una.
        if (format === 'IMAGE') headerFormat = 'IMAGE';
        else if (format === 'TEXT') header = component.text ?? '';
        else return null;
        break;
      }
      case 'BODY':
        body = component.text ?? '';
        examples = firstExampleRow(component.example?.body_text);
        break;
      case 'FOOTER':
        footer = component.text ?? '';
        break;
      case 'BUTTONS': {
        const parsed = (component.buttons ?? []).map(toDraftButton);
        if (parsed.some((button) => button === null)) return null;
        buttons = parsed as TemplateDraftButton[];
        break;
      }
      default:
        return null;
    }
  }
  if (body === undefined) return null;

  const placeholders = new Set([...body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((match) => match[1]));
  const names = bodyVariableNames(template.variables);
  const category = (TEMPLATE_DRAFT_CATEGORIES as readonly string[]).includes(template.category ?? '')
    ? (template.category as TemplateDraftCategory)
    : 'UTILITY';

  return {
    name: template.name,
    language: template.language,
    category,
    displayName: template.displayName ?? '',
    ...(headerFormat === 'IMAGE'
      ? { headerFormat, headerImageId: template.headerImageId ?? undefined }
      : { header }),
    body,
    footer,
    variables: Array.from({ length: placeholders.size }, (_, index) => ({
      name: names[index] ?? `variable_${index + 1}`,
      example: examples[index] ?? '',
    })),
    buttons,
  };
}

function toDraftButton(button: {
  type?: string;
  text?: string;
  url?: string;
  phone_number?: string;
}): TemplateDraftButton | null {
  const text = button.text ?? '';
  switch (button.type?.toUpperCase()) {
    case 'QUICK_REPLY':
      return { type: 'QUICK_REPLY', text };
    case 'URL':
      return { type: 'URL', text, url: button.url ?? '' };
    case 'PHONE_NUMBER':
      return { type: 'PHONE_NUMBER', text, phoneNumber: button.phone_number ?? '' };
    default:
      return null;
  }
}

/** `example.body_text` es `[[...]]`: la primera fila son los ejemplos en orden. */
function firstExampleRow(value: unknown): string[] {
  const row = Array.isArray(value) ? value[0] : undefined;
  return Array.isArray(row) ? row.map((item) => (typeof item === 'string' ? item : String(item ?? ''))) : [];
}

function bodyVariableNames(variables: unknown): string[] {
  const body = (variables as { body?: unknown } | null)?.body;
  return Array.isArray(body) ? body.filter((name): name is string => typeof name === 'string') : [];
}
