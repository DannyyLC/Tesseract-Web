import type { WBInboundFields } from '../payload-consumers/wb-payload-consumer.interface';

/**
 * Payload del webhook de WhatsApp de la Cloud API de Meta. Solo se tipa lo que se lee.
 *
 * https://developers.facebook.com/docs/whatsapp/cloud-api/webhooks/components
 */
export interface MetaWebhookPayload {
  /** `whatsapp_business_account` para WhatsApp; otro valor = webhook que no es nuestro. */
  object: string;
  entry?: MetaWebhookEntry[];
}

export interface MetaWebhookEntry {
  /** WABA id. */
  id: string;
  /** Unix en segundos: cuándo se disparó el webhook. */
  time?: number;
  changes?: MetaWebhookChange[];
}

export interface MetaWebhookChange {
  /**
   * `messages` para lo entrante (y acuses en `statuses`); `smb_message_echoes` en coexistencia;
   * `message_template_status_update` y `template_category_update` para plantillas.
   */
  field: string;
  value: MetaWebhookValue;
}

export interface MetaWebhookValue {
  messaging_product?: 'whatsapp';
  metadata?: { display_phone_number?: string; phone_number_id?: string };
  contacts?: { wa_id?: string; profile?: { name?: string } }[];
  messages?: MetaMessage[];
  message_echoes?: MetaMessage[];

  // Plantillas (`message_template_status_update`, `template_category_update`).
  event?: string;
  /** Número en el JSON de Meta. */
  message_template_id?: number | string;
  message_template_name?: string;
  /** Con guion (`en-US`), a diferencia de la API de plantillas (`en_US`). */
  message_template_language?: string;
  reason?: string | null;
  message_template_category?: string;
  previous_category?: string;
  new_category?: string;
  /** Solo en el aviso de recategorización en 24 h. */
  correct_category?: string;
}

export interface MetaMedia {
  id?: string;
  mime_type?: string;
  sha256?: string;
  caption?: string;
}

export interface MetaMessage extends Omit<WBInboundFields, 'context'> {
  id: string;
  from?: string;
  /** Solo en echoes: el cliente al que escribió el negocio. */
  to?: string;
  /** Unix en segundos, como string. */
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  image?: MetaMedia;
  audio?: MetaMedia;
  video?: MetaMedia;
  context?: { id?: string };
}
