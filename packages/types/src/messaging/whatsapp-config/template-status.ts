import type { WhatsAppTemplateStatusCounts } from './index';

export type WhatsAppTemplateStatusGroup = keyof WhatsAppTemplateStatusCounts;

/**
 * El grupo de la vista de estados al que pertenece un estado de Meta/YCloud. Lo comparten el conteo
 * del gateway (lista de números) y el resumen del modal de plantillas, para que nunca difieran.
 */
export function templateStatusGroup(status: string | null | undefined): WhatsAppTemplateStatusGroup {
  switch (status) {
    case 'APPROVED':
      return 'approved';
    // `IN_APPEAL`: se apeló un rechazo y Meta lo vuelve a revisar.
    case 'PENDING':
    case 'IN_APPEAL':
      return 'pending';
    case 'REJECTED':
      return 'rejected';
    case 'PAUSED':
    case 'DISABLED':
      return 'paused';
    default:
      return 'unknown';
  }
}

export const emptyTemplateStatusCounts = (): WhatsAppTemplateStatusCounts => ({
  approved: 0,
  pending: 0,
  rejected: 0,
  paused: 0,
  unknown: 0,
});

/** Meta promete revisar en 24 h; pasado eso conviene mirar en WhatsApp Manager. */
export const TEMPLATE_REVIEW_EXPECTED_MS = 24 * 60 * 60 * 1000;
