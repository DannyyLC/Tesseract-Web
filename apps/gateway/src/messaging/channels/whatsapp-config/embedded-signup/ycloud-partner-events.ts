import type { TemplateEventResult } from '../templates/status-events/whatsapp-template-status-events.service';

/** `type` del evento de YCloud que avisa cambios en una WABA, incluida la vinculación por partner. */
export const YCLOUD_BUSINESS_ACCOUNT_UPDATED = 'whatsapp.business_account.updated';

/**
 * Valores de `whatsappBusinessAccount.updateEvent` que esta integración atiende. El resto
 * (`DISABLED_UPDATE`, `ACCOUNT_RESTRICTION`, ...) se acusa y se ignora.
 */
export enum YCloudWabaUpdateEvent {
  /** La WABA se vinculó al partner: es la confirmación de un alta por Embedded Signup. */
  PartnerAdded = 'PARTNER_ADDED',
  /**
   * La app del partner quedó instalada en la WABA. Es lo que llega al terminar un alta por
   * coexistencia (WhatsApp Business App), en lugar de `PARTNER_ADDED`; Meta lo manda al completar
   * el Embedded Signup de instalación de app. Se trata igual que `PARTNER_ADDED`.
   */
  PartnerAppInstalled = 'PARTNER_APP_INSTALLED',
  PartnerRemoved = 'PARTNER_REMOVED',
  PartnerAppUninstalled = 'PARTNER_APP_UNINSTALLED',
}

/**
 * Webhook `whatsapp.business_account.updated`. Solo lo que se lee. `partnerCustomerId` y
 * `paymentMethodAttached` los documenta la página de Partner Direct Link, no la referencia del
 * webhook: se tratan como opcionales.
 */
export interface YCloudBusinessAccountUpdatedEvent {
  id: string;
  type: typeof YCLOUD_BUSINESS_ACCOUNT_UPDATED;
  createTime?: string;
  whatsappBusinessAccount?: {
    id?: string;
    name?: string;
    updateEvent?: string;
    paymentMethodAttached?: boolean;
    partnerCustomerId?: string;
  };
}

export function isBusinessAccountUpdatedEvent(
  body: unknown,
): body is YCloudBusinessAccountUpdatedEvent {
  return (
    typeof body === 'object' &&
    body !== null &&
    (body as { type?: unknown }).type === YCLOUD_BUSINESS_ACCOUNT_UPDATED
  );
}

/** Lo que devuelve el webhook de partner: el resultado de la acción, para el log de YCloud y los tests. */
export type PartnerEventResult =
  | {
      received: true;
      action: 'linked';
      sessionId: string;
      wabaId: string;
      phoneNumber: string;
      /** Si el número ya existía (`reconnected`), se recuperó de un borrado o se creó. */
      link: 'reconnected' | 'restored' | 'created';
    }
  | { received: true; action: 'unlinked'; wabaId: string; affectedConfigs: number }
  | { received: true; action: 'ignored'; reason: string }
  | { received: true; action: 'failed'; sessionId: string; reason: string }
  | { received: true; action: 'template'; result: TemplateEventResult }
  | { received: true; duplicate: true };
