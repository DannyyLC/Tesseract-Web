/**
 * Una plantilla de WhatsApp por crear desde el superadmin, sus reglas y el cuerpo que se manda a
 * Meta/YCloud. Vive aquí para que el panel marque los errores mientras se escribe y el gateway
 * aplique exactamente las mismas reglas antes de llamar al proveedor.
 *
 * Siempre posicional (`{{1}}`, `{{2}}`…). El nombre de cada variable no viaja a Meta: es la etiqueta
 * con la que el agente sabe qué llena en cada posición (se guarda en `variables.body`).
 *
 * Reglas tomadas de la documentación de plantillas de Meta (docs/plans/crear-plantillas-whatsapp.md).
 */

/** `AUTHENTICATION` no: exige un botón de código que el envío no arma. */
export const TEMPLATE_DRAFT_CATEGORIES = ['UTILITY', 'MARKETING'] as const;
export type TemplateDraftCategory = (typeof TEMPLATE_DRAFT_CATEGORIES)[number];

export const TEMPLATE_DRAFT_LANGUAGES = ['es_MX', 'es', 'en_US', 'en'] as const;

/**
 * `IMAGE`: el header es una imagen. Meta la pide como ejemplo al revisar la plantilla y otra vez en
 * cada envío. Solo YCloud: Meta directo exige subirla antes con su Resumable Upload API.
 */
export const TEMPLATE_DRAFT_HEADER_FORMATS = ['TEXT', 'IMAGE'] as const;
export type TemplateDraftHeaderFormat = (typeof TEMPLATE_DRAFT_HEADER_FORMATS)[number];

export const TEMPLATE_DRAFT_LIMITS = {
  name: 512,
  body: 1024,
  header: 60,
  footer: 60,
  buttons: 10,
  buttonText: 25,
  url: 2000,
  urlButtons: 2,
  phoneButtons: 1,
} as const;

export interface TemplateDraftVariable {
  /** Etiqueta para el agente (`nombre_cliente`). No viaja a Meta. */
  name: string;
  /** Valor de ejemplo. Meta lo exige para revisar la plantilla. */
  example: string;
}

export type TemplateDraftButton =
  | { type: 'QUICK_REPLY'; text: string }
  | { type: 'URL'; text: string; url: string }
  | { type: 'PHONE_NUMBER'; text: string; phoneNumber: string };

export interface WhatsAppTemplateDraft {
  name: string;
  language: string;
  category: TemplateDraftCategory;
  /** Nombre amigable para el panel. No viaja a Meta. */
  displayName?: string;
  /** Sin valor = `TEXT`. */
  headerFormat?: TemplateDraftHeaderFormat;
  /** Header de texto fijo, sin variables. Solo con `headerFormat` `TEXT`. */
  header?: string;
  /**
   * Con `headerFormat` `IMAGE`: la imagen ya subida (`PUT …/templates/header-image`). Es el ejemplo
   * que revisa Meta y la imagen que se envía cuando el envío no trae otra.
   */
  headerImageId?: string;
  /** Con `{{1}}`, `{{2}}`… en el orden de `variables`. */
  body: string;
  footer?: string;
  /** Una por placeholder: `variables[0]` es `{{1}}`. */
  variables: TemplateDraftVariable[];
  buttons?: TemplateDraftButton[];
}

export type TemplateDraftErrorCode =
  | 'name_required'
  | 'name_invalid'
  | 'language_invalid'
  | 'category_invalid'
  | 'body_required'
  | 'body_too_long'
  | 'placeholders_not_positional'
  | 'placeholders_not_sequential'
  | 'placeholders_mismatch'
  | 'placeholders_adjacent'
  | 'variable_name_invalid'
  | 'variable_name_duplicate'
  | 'variable_example_required'
  | 'header_too_long'
  | 'header_variables'
  | 'header_format_invalid'
  | 'header_image_required'
  | 'footer_too_long'
  | 'footer_variables'
  | 'too_many_buttons'
  | 'too_many_url_buttons'
  | 'too_many_phone_buttons'
  | 'quick_replies_not_grouped'
  | 'button_text_invalid'
  | 'button_url_invalid'
  | 'button_phone_invalid';

/** No bloquean: Meta suele rechazarlas, pero no siempre. */
export type TemplateDraftWarningCode = 'variable_at_start' | 'variable_at_end';

export interface TemplateDraftIssue<Code extends string> {
  /** Campo al que pertenece: `name`, `body`, `variables.0.example`, `buttons.1.url`… */
  field: string;
  code: Code;
}

export interface TemplateDraftValidation {
  errors: TemplateDraftIssue<TemplateDraftErrorCode>[];
  warnings: TemplateDraftIssue<TemplateDraftWarningCode>[];
}

const NAME_PATTERN = /^[a-z0-9_]+$/;
export const VARIABLE_NAME_PATTERN = /^[a-z0-9_]+$/;
const LANGUAGE_PATTERN = /^[a-z]{2,3}(_[A-Z]{2})?$/;
const PHONE_PATTERN = /^\+\d{8,15}$/;
const URL_PATTERN = /^https?:\/\/\S+$/;
const PLACEHOLDER = /\{\{\s*([^{}\s]+)\s*\}\}/g;

/** Los placeholders del texto en orden de aparición, sin repetir, tal como están escritos. */
export function templatePlaceholders(text: string): string[] {
  const seen = new Set<string>();
  for (const match of text.matchAll(PLACEHOLDER)) seen.add(match[1]);
  return [...seen];
}

/**
 * Deja los placeholders numerados `1…n` en el orden en que aparecen y acomoda `variables` igual:
 * si se borra `{{2}}` de tres, el que era `{{3}}` pasa a `{{2}}` con su nombre y su ejemplo. Una
 * variable que ya no aparece se quita; un número escrito a mano sin variable recibe una vacía.
 * Lo que no es numérico se deja como está (lo marca la validación).
 */
export function renumberTemplatePlaceholders(
  body: string,
  variables: TemplateDraftVariable[],
): { body: string; variables: TemplateDraftVariable[] } {
  const order = templatePlaceholders(body).filter((key) => /^\d+$/.test(key));
  const position = new Map(order.map((key, index) => [key, index + 1]));

  const renumbered = body.replace(PLACEHOLDER, (match, key: string) =>
    position.has(key) ? `{{${position.get(key)}}}` : match,
  );
  const reordered = order.map(
    (key) => variables[Number(key) - 1] ?? { name: '', example: '' },
  );
  return { body: renumbered, variables: reordered };
}

export function validateTemplateDraft(draft: WhatsAppTemplateDraft): TemplateDraftValidation {
  const errors: TemplateDraftIssue<TemplateDraftErrorCode>[] = [];
  const warnings: TemplateDraftIssue<TemplateDraftWarningCode>[] = [];
  const error = (field: string, code: TemplateDraftErrorCode) => errors.push({ field, code });

  const name = draft.name?.trim() ?? '';
  if (!name) error('name', 'name_required');
  else if (!NAME_PATTERN.test(name) || name.length > TEMPLATE_DRAFT_LIMITS.name) {
    error('name', 'name_invalid');
  }

  if (!LANGUAGE_PATTERN.test(draft.language?.trim() ?? '')) error('language', 'language_invalid');
  if (!(TEMPLATE_DRAFT_CATEGORIES as readonly string[]).includes(draft.category)) {
    error('category', 'category_invalid');
  }

  const body = draft.body?.trim() ?? '';
  const variables = draft.variables ?? [];
  if (!body) {
    error('body', 'body_required');
  } else {
    if (body.length > TEMPLATE_DRAFT_LIMITS.body) error('body', 'body_too_long');

    const placeholders = templatePlaceholders(body);
    const numbers = placeholders.filter((key) => /^\d+$/.test(key)).map(Number);
    if (numbers.length !== placeholders.length) {
      error('body', 'placeholders_not_positional');
    } else if ([...numbers].sort((a, b) => a - b).some((value, index) => value !== index + 1)) {
      error('body', 'placeholders_not_sequential');
    } else if (numbers.length !== variables.length) {
      error('body', 'placeholders_mismatch');
    }
    if (/\}\}\s*\{\{/.test(body)) error('body', 'placeholders_adjacent');

    if (body.startsWith('{{')) warnings.push({ field: 'body', code: 'variable_at_start' });
    if (body.endsWith('}}')) warnings.push({ field: 'body', code: 'variable_at_end' });
  }

  const seenNames = new Set<string>();
  variables.forEach((variable, index) => {
    const variableName = variable.name?.trim() ?? '';
    if (!VARIABLE_NAME_PATTERN.test(variableName)) {
      error(`variables.${index}.name`, 'variable_name_invalid');
    } else if (seenNames.has(variableName)) {
      error(`variables.${index}.name`, 'variable_name_duplicate');
    }
    seenNames.add(variableName);
    if (!variable.example?.trim()) error(`variables.${index}.example`, 'variable_example_required');
  });

  const headerFormat = draft.headerFormat ?? 'TEXT';
  if (!(TEMPLATE_DRAFT_HEADER_FORMATS as readonly string[]).includes(headerFormat)) {
    error('headerFormat', 'header_format_invalid');
  } else if (headerFormat === 'IMAGE') {
    if (!draft.headerImageId?.trim()) error('headerImageId', 'header_image_required');
  } else {
    const header = draft.header?.trim() ?? '';
    if (header.length > TEMPLATE_DRAFT_LIMITS.header) error('header', 'header_too_long');
    if (header.includes('{{')) error('header', 'header_variables');
  }

  const footer = draft.footer?.trim() ?? '';
  if (footer.length > TEMPLATE_DRAFT_LIMITS.footer) error('footer', 'footer_too_long');
  if (footer.includes('{{')) error('footer', 'footer_variables');

  const buttons = draft.buttons ?? [];
  if (buttons.length > TEMPLATE_DRAFT_LIMITS.buttons) error('buttons', 'too_many_buttons');
  if (buttons.filter((b) => b.type === 'URL').length > TEMPLATE_DRAFT_LIMITS.urlButtons) {
    error('buttons', 'too_many_url_buttons');
  }
  if (buttons.filter((b) => b.type === 'PHONE_NUMBER').length > TEMPLATE_DRAFT_LIMITS.phoneButtons) {
    error('buttons', 'too_many_phone_buttons');
  }
  // Meta exige las respuestas rápidas juntas, antes que los demás botones.
  const firstOther = buttons.findIndex((b) => b.type !== 'QUICK_REPLY');
  if (firstOther !== -1 && buttons.slice(firstOther).some((b) => b.type === 'QUICK_REPLY')) {
    error('buttons', 'quick_replies_not_grouped');
  }
  buttons.forEach((button, index) => {
    const text = button.text?.trim() ?? '';
    if (!text || text.length > TEMPLATE_DRAFT_LIMITS.buttonText || text.includes('{{')) {
      error(`buttons.${index}.text`, 'button_text_invalid');
    }
    if (button.type === 'URL') {
      const url = button.url?.trim() ?? '';
      if (!URL_PATTERN.test(url) || url.length > TEMPLATE_DRAFT_LIMITS.url || url.includes('{{')) {
        error(`buttons.${index}.url`, 'button_url_invalid');
      }
    }
    if (button.type === 'PHONE_NUMBER' && !PHONE_PATTERN.test(button.phoneNumber?.trim() ?? '')) {
      error(`buttons.${index}.phoneNumber`, 'button_phone_invalid');
    }
  });

  return { errors, warnings };
}

/** Un componente en el formato de la Cloud API, que YCloud replica. */
export type TemplateComponentPayload = Record<string, unknown>;

/**
 * Los `components` que se mandan a Meta/YCloud. Asume un borrador ya validado: no vuelve a revisar
 * las reglas. Todo va recortado; los ejemplos van en el orden de `variables`.
 *
 * @param headerImageUrl Obligatorio con header `IMAGE`: un enlace que el proveedor pueda descargar
 *   ahora (Meta baja el ejemplo al recibir la plantilla). Sin él se lanza: mandar la plantilla sin
 *   su imagen haría que Meta revise otra cosa.
 */
export function buildTemplateDraftComponents(
  draft: WhatsAppTemplateDraft,
  headerImageUrl?: string,
): TemplateComponentPayload[] {
  const components: TemplateComponentPayload[] = [];

  if (draft.headerFormat === 'IMAGE') {
    if (!headerImageUrl) throw new Error('An IMAGE header needs the URL of its sample image');
    components.push({ type: 'HEADER', format: 'IMAGE', example: { header_url: [headerImageUrl] } });
  } else {
    const header = draft.header?.trim();
    if (header) components.push({ type: 'HEADER', format: 'TEXT', text: header });
  }

  const examples = draft.variables.map((variable) => variable.example.trim());
  components.push({
    type: 'BODY',
    text: draft.body.trim(),
    ...(examples.length > 0 && { example: { body_text: [examples] } }),
  });

  const footer = draft.footer?.trim();
  if (footer) components.push({ type: 'FOOTER', text: footer });

  const buttons = draft.buttons ?? [];
  if (buttons.length > 0) {
    components.push({
      type: 'BUTTONS',
      buttons: buttons.map((button) => {
        if (button.type === 'URL') {
          return { type: 'URL', text: button.text.trim(), url: button.url.trim() };
        }
        if (button.type === 'PHONE_NUMBER') {
          return { type: 'PHONE_NUMBER', text: button.text.trim(), phone_number: button.phoneNumber.trim() };
        }
        return { type: 'QUICK_REPLY', text: button.text.trim() };
      }),
    });
  }

  return components;
}
