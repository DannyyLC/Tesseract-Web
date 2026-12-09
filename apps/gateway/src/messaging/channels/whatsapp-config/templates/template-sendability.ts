import { Prisma, WhatsAppTemplate } from '@tesseract/database';

/** Lo que el envío necesita saber de una plantilla guardada. */
export type SendableTemplate = Pick<
  WhatsAppTemplate,
  'name' | 'language' | 'variables' | 'status' | 'parameterFormat' | 'unsupportedReason'
>;

/** La plantilla no se puede enviar tal como está guardada. El mensaje es para logs y el panel. */
export class TemplateNotSendableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TemplateNotSendableError';
  }
}

/**
 * Por qué no se puede enviar, o `null` si se puede. Una plantilla capturada a mano y nunca
 * importada no tiene `status`: se intenta, como siempre, y responde el proveedor.
 */
export function templateNotSendableReason(template: SendableTemplate): string | null {
  if (template.status && template.status !== 'APPROVED') {
    return `La plantilla ${template.name} no está aprobada en Meta (estado: ${template.status})`;
  }
  if (template.unsupportedReason) {
    return `La plantilla ${template.name} usa algo que el envío todavía no sabe armar (${template.unsupportedReason})`;
  }
  return null;
}

/**
 * La misma regla que `templateNotSendableReason`, como filtro de Prisma: para no ofrecerle al
 * equipo ni al agente una plantilla que el envío va a rechazar.
 */
export const SENDABLE_TEMPLATE_WHERE = {
  unsupportedReason: null,
  OR: [{ status: null }, { status: 'APPROVED' }],
} satisfies Prisma.WhatsAppTemplateWhereInput;

/** Nombres de las variables del cuerpo, en orden. */
export function templateBodyVariableNames(template: Pick<WhatsAppTemplate, 'variables'>): string[] {
  const body = (template.variables as { body?: unknown } | null)?.body;
  return Array.isArray(body) ? body.map(String) : [];
}
