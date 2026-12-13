import { templatePlaceholders, VARIABLE_NAME_PATTERN } from './template-draft';

/**
 * Los nombres de las variables de una plantilla que ya existe en Meta. Lo comparten el panel (marcar
 * el error junto a cada hueco) y el gateway (no guardar una lista que descuadre los envíos).
 *
 * A Meta no le llegan los nombres, le llega la posición: `names[0]` es `{{1}}`, `names[1]` es
 * `{{2}}`… Con un nombre de más o de menos Meta rechaza el mensaje, y con uno repetido los dos
 * huecos salen con el mismo valor.
 */

/**
 * Los huecos del cuerpo en el orden en que se mandan sus valores. Los numerados van por número
 * aunque el texto los use en otro orden ("{{2}}, hola {{1}}").
 */
export function templateBodySlots(body: string | null | undefined): string[] {
  const keys = templatePlaceholders(body ?? '');
  return keys.every((key) => /^\d+$/.test(key))
    ? [...keys].sort((a, b) => Number(a) - Number(b))
    : keys;
}

export type TemplateVariableNameErrorCode =
  | 'variable_count_mismatch'
  | 'variable_name_invalid'
  | 'variable_name_duplicate'
  /** Plantilla `NAMED`: el nombre viaja en el envío y tiene que ser el de Meta. */
  | 'variable_name_locked';

export interface TemplateVariableNameIssue {
  /** Posición en `names`; `null` si el problema es la lista completa. */
  index: number | null;
  code: TemplateVariableNameErrorCode;
}

export function validateTemplateVariableNames(template: {
  /** Sin texto no se sabe cuántos huecos hay: solo se revisan los nombres. */
  body: string | null | undefined;
  names: string[];
  parameterFormat?: string | null;
}): TemplateVariableNameIssue[] {
  const { body, names, parameterFormat } = template;
  const issues: TemplateVariableNameIssue[] = [];
  const slots = templateBodySlots(body);

  if (body?.trim() && slots.length !== names.length) {
    issues.push({ index: null, code: 'variable_count_mismatch' });
  }

  if (parameterFormat === 'NAMED') {
    names.forEach((name, index) => {
      if (index < slots.length && name !== slots[index]) {
        issues.push({ index, code: 'variable_name_locked' });
      }
    });
    return issues;
  }

  const seen = new Set<string>();
  names.forEach((name, index) => {
    if (!VARIABLE_NAME_PATTERN.test(name)) issues.push({ index, code: 'variable_name_invalid' });
    else if (seen.has(name)) issues.push({ index, code: 'variable_name_duplicate' });
    seen.add(name);
  });
  return issues;
}

/** El cuerpo como lo lee el agente: cada hueco con su nombre. Sin nombre, se queda como está. */
export function templateBodyWithNames(body: string, names: string[]): string {
  const nameOf = new Map(templateBodySlots(body).map((slot, index) => [slot, names[index]]));
  return body.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (match, key: string) =>
    nameOf.get(key) ? `{{${nameOf.get(key)}}}` : match,
  );
}
