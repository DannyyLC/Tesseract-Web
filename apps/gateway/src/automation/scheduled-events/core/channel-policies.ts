import { ConversationChannel } from '@tesseract/database';

/**
 * Reglas de cada canal para los mensajes que inicia la plataforma (eventos programados).
 *
 * No las decidimos nosotros: las impone el proveedor de cada canal. Viven en un solo archivo
 * tipado para que el compilador valide cada regla y un canal nuevo sea solo una entrada más
 * (ver docs/plans/eventos-programados.md, "Reglas por canal").
 *
 * Fuentes verificadas el 2026-11-25:
 *  - WhatsApp: la ventana de servicio dura 24 h desde el último mensaje o llamada del cliente;
 *    fuera de ella solo plantillas aprobadas.
 *  - Messenger: ventana estándar de 24 h; fuera de ella solo mensajes de utilidad con plantilla
 *    aprobada (pedidos, cuenta, recordatorios), sin marketing.
 *  - Telegram: sin ventana ni plantillas. Un bot puede escribir en cualquier momento a un chat que
 *    ya le habló; si el usuario lo bloqueó, la Bot API rechaza el envío y el evento queda FAILED.
 */
export type OutsideWindowRule =
  /** Solo la plantilla de eventos del workflow para ese canal. */
  | 'template'
  /** Solo plantilla de utilidad (sin marketing). Pendiente: Messenger aún no tiene plantillas. */
  | 'utility_template'
  /** El canal no permite escribir fuera de la ventana. */
  | 'none';

export type EventDelivery =
  /** Se manda por WhatsApp (YCloud/Meta). */
  | 'whatsapp'
  /** Se manda por la Send API de Messenger. */
  | 'messenger'
  /** Se manda por la Bot API de Telegram. */
  | 'telegram'
  /** Solo se guarda en la conversación; el usuario lo ve al abrirla (sin push por ahora). */
  | 'store'
  /** El canal no admite mensajes iniciados por la plataforma. */
  | 'unsupported';

export interface ChannelPolicy {
  delivery: EventDelivery;
  /** Horas de la ventana de texto libre. `null` = sin ventana (siempre texto libre). */
  freeformWindowHours: number | null;
  outsideWindow: OutsideWindowRule;
  /** Llave de la plantilla en `TenantTool.config.templates` de la tool de eventos. */
  templateKey?: 'whatsapp' | 'messenger';
}

export const CHANNEL_POLICIES: Record<ConversationChannel, ChannelPolicy> = {
  [ConversationChannel.WHATSAPP]: {
    delivery: 'whatsapp',
    freeformWindowHours: 24,
    outsideWindow: 'template',
    templateKey: 'whatsapp',
  },
  [ConversationChannel.MESSENGER]: {
    delivery: 'messenger',
    freeformWindowHours: 24,
    outsideWindow: 'utility_template',
    templateKey: 'messenger',
  },
  [ConversationChannel.TELEGRAM]: {
    delivery: 'telegram',
    freeformWindowHours: null,
    outsideWindow: 'none',
  },
  [ConversationChannel.DASHBOARD]: {
    delivery: 'store',
    freeformWindowHours: null,
    outsideWindow: 'none',
  },
  [ConversationChannel.WEB]: {
    delivery: 'store',
    freeformWindowHours: null,
    outsideWindow: 'none',
  },
  [ConversationChannel.API]: {
    delivery: 'store',
    freeformWindowHours: null,
    outsideWindow: 'none',
  },
  [ConversationChannel.CRON]: {
    delivery: 'unsupported',
    freeformWindowHours: null,
    outsideWindow: 'none',
  },
};

export type EventMode =
  | { mode: 'free'; policy: ChannelPolicy }
  | { mode: 'template'; policy: ChannelPolicy; templateKey: 'whatsapp' | 'messenger' }
  | { mode: 'unavailable'; policy: ChannelPolicy; reason: string };

/**
 * Qué puede hacer un evento en esta conversación ahora mismo: escribir libre, solo llenar la
 * plantilla, o nada. Es la única función que decide esto.
 */
export function resolveEventMode(
  channel: ConversationChannel,
  lastInboundAt: Date | null | undefined,
  now: Date = new Date(),
): EventMode {
  const policy = CHANNEL_POLICIES[channel];

  if (!policy || policy.delivery === 'unsupported') {
    return {
      mode: 'unavailable',
      policy: policy ?? CHANNEL_POLICIES[ConversationChannel.CRON],
      reason: `El canal ${channel} no admite mensajes iniciados por la plataforma`,
    };
  }

  if (policy.freeformWindowHours === null) {
    return { mode: 'free', policy };
  }

  const windowOpen =
    !!lastInboundAt &&
    now.getTime() - lastInboundAt.getTime() < policy.freeformWindowHours * 60 * 60 * 1000;

  if (windowOpen) {
    return { mode: 'free', policy };
  }

  if (policy.outsideWindow === 'template' && policy.templateKey) {
    return { mode: 'template', policy, templateKey: policy.templateKey };
  }

  if (policy.outsideWindow === 'utility_template') {
    // Messenger fuera de la ventana solo admite plantillas de utilidad, que todavía no existen en
    // la plataforma (requiere el permiso `page_utility_messaging`). Hasta entonces, caduca.
    return {
      mode: 'unavailable',
      policy,
      reason: `Ventana de ${policy.freeformWindowHours} h cerrada en ${channel} y sus plantillas de utilidad aún no están disponibles`,
    };
  }

  return {
    mode: 'unavailable',
    policy,
    reason: `Ventana de ${policy.freeformWindowHours} h cerrada en ${channel}`,
  };
}
