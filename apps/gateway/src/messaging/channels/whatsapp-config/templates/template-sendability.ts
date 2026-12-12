import { Prisma, WhatsAppTemplate } from '@tesseract/database';

/** Lo que el envío necesita saber de una plantilla guardada. */
export type SendableTemplate = Pick<
  WhatsAppTemplate,
  | 'name'
  | 'language'
  | 'variables'
  | 'status'
  | 'parameterFormat'
  | 'unsupportedReason'
  | 'headerFormat'
  | 'headerImageId'
  | 'whatsAppConfigId'
>;

/** La plantilla no se puede enviar tal como está guardada. El mensaje es para logs y el panel. */
export class TemplateNotSendableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TemplateNotSendableError';
  }
}

/** Si la plantilla lleva una imagen en el header, que hay que mandar en cada envío. */
export function hasImageHeader(template: Pick<WhatsAppTemplate, 'headerFormat'>): boolean {
  return template.headerFormat === 'IMAGE';
}

/**
 * Por qué no se puede enviar, o `null` si se puede. Una plantilla capturada a mano y nunca
 * importada no tiene `status`: se intenta, como siempre, y responde el proveedor.
 *
 * @param withHeaderImage El envío trae su propia imagen para el header: una plantilla `IMAGE` sin
 *   imagen guardada se puede mandar con ella.
 */
export function templateNotSendableReason(
  template: SendableTemplate,
  withHeaderImage = false,
): string | null {
  if (template.status && template.status !== 'APPROVED') {
    return `La plantilla ${template.name} no está aprobada en Meta (estado: ${template.status})`;
  }
  if (template.unsupportedReason) {
    return `La plantilla ${template.name} usa algo que el envío todavía no sabe armar (${template.unsupportedReason})`;
  }
  if (hasImageHeader(template) && !template.headerImageId && !withHeaderImage) {
    return `La plantilla ${template.name} lleva imagen en el header y no tiene una asignada`;
  }
  return null;
}

/**
 * La misma regla que `templateNotSendableReason`, como filtro de Prisma: para no ofrecerle al
 * equipo ni al agente una plantilla que el envío va a rechazar. Una `IMAGE` sin imagen guardada
 * queda fuera: quien la ofrece no tiene otra imagen que mandar.
 */
export const SENDABLE_TEMPLATE_WHERE = {
  unsupportedReason: null,
  AND: [
    { OR: [{ status: null }, { status: 'APPROVED' }] },
    { OR: [{ headerFormat: null }, { headerFormat: { not: 'IMAGE' } }, { headerImageId: { not: null } }] },
  ],
} satisfies Prisma.WhatsAppTemplateWhereInput;

/** Nombres de las variables del cuerpo, en orden. */
export function templateBodyVariableNames(template: Pick<WhatsAppTemplate, 'variables'>): string[] {
  const body = (template.variables as { body?: unknown } | null)?.body;
  return Array.isArray(body) ? body.map(String) : [];
}
