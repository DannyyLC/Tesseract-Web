import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger } from 'winston';
import * as crypto from 'crypto';
import { PrismaService } from '@/platform/database/prisma.service';
import { WebhookDedupService } from '@/platform/webhooks/webhook-dedup.service';
import { EmailService } from '@/messaging/notifications/email/email.service';
import { maskPhone } from '@/platform/common/utils/mask-phone';
import { describeError } from '@/platform/common/utils/error-message';
import { MetaWebhookPayload } from '../../dto';
import { WhatsappConfigService } from '../../whatsapp-config.service';
import { WEBHOOK_PROVIDER_META_WHATSAPP } from '../../whatsapp-worker.constants';
import {
  TemplateStatusEvent,
  YCloudTemplateEvent,
  metaTemplateEventKey,
  parseMetaTemplateEvents,
  parseYCloudTemplateEvent,
} from './template-status-event';

/** Estados que dejan de poder enviarse y rompen los seguimientos que usan la plantilla. */
const ALERT_STATUSES = new Set(['REJECTED', 'PAUSED', 'DISABLED']);

/** Lo que se hizo con un evento, para el log y la respuesta del webhook. */
export type TemplateEventResult =
  | { action: 'updated'; templates: number; changed: number }
  | { action: 'ignored'; reason: string };

export interface TemplateWebhookOutcome {
  status: HttpStatus;
  body: { received: boolean; results?: TemplateEventResult[] };
}

/**
 * Estado de revisión y categoría de las plantillas por webhook, para no depender de "Actualizar
 * estados". Meta los manda al webhook de WhatsApp de la app (`message_template_status_update`,
 * `template_category_update`) y YCloud al de partner (`whatsapp.template.reviewed`,
 * `whatsapp.template.category_updated`).
 *
 * Una plantilla es de la WABA: el evento actualiza todas las filas que la guardan, en cualquier
 * número de esa WABA y de ese proveedor. Si pasa a rechazada, pausada o deshabilitada, avisa al
 * equipo por correo: los seguimientos que la usan van a fallar.
 *
 * Idempotente: el mismo evento dos veces deja el mismo estado y no vuelve a avisar, y un evento
 * más viejo que el último cambio guardado se descarta (los proveedores reintentan, y en desorden).
 */
@Injectable()
export class WhatsappTemplateStatusEventsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly whatsappConfigService: WhatsappConfigService,
    private readonly webhookDedup: WebhookDedupService,
    private readonly emailService: EmailService,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
  ) {}

  /**
   * Webhook de Meta con cambios de plantilla. No trae número de teléfono, así que la firma se
   * valida con el app secret de los números `meta` de las WABAs del payload: basta uno, porque la
   * firma cubre el body completo. Nada se lee de la base para escribir antes de validarla.
   */
  async processMetaWebhook(
    rawBody: Buffer | undefined,
    signatureHeader: string | undefined,
    payload: MetaWebhookPayload,
  ): Promise<TemplateWebhookOutcome> {
    const events = parseMetaTemplateEvents(payload);
    if (events.length === 0) return { status: HttpStatus.OK, body: { received: true, results: [] } };

    const wabaIds = [...new Set(events.map((event) => event.wabaId))];
    if (!(await this.isValidMetaSignature(rawBody, signatureHeader, wabaIds))) {
      this.logger.warn('Webhook de plantillas de Meta con firma inválida o de una WABA desconocida', {
        wabaIds,
      });
      return { status: HttpStatus.UNAUTHORIZED, body: { received: false } };
    }

    const results: TemplateEventResult[] = [];
    for (const event of events) {
      const key = metaTemplateEventKey(event);
      if (!(await this.webhookDedup.claim(WEBHOOK_PROVIDER_META_WHATSAPP, key, event.providerEvent))) {
        results.push({ action: 'ignored', reason: 'duplicate' });
        continue;
      }
      try {
        results.push(await this.apply(event));
      } catch (error) {
        // Se libera para que el reintento de Meta lo vuelva a intentar. Lo ya aplicado del mismo
        // lote conserva su claim: al reintentarse, sale como duplicado.
        await this.webhookDedup.release(WEBHOOK_PROVIDER_META_WHATSAPP, key);
        this.logger.error('No se pudo aplicar el cambio de plantilla de Meta', {
          wabaId: event.wabaId,
          template: `${event.name} (${event.language})`,
          providerEvent: event.providerEvent,
          error: describeError(error),
        });
        return { status: HttpStatus.INTERNAL_SERVER_ERROR, body: { received: false } };
      }
    }
    return { status: HttpStatus.OK, body: { received: true, results } };
  }

  /**
   * Evento de YCloud ya autenticado y deduplicado por el webhook de partner (por `id`). Si lanza,
   * ese webhook libera el claim y contesta 500 para que YCloud reintente.
   */
  async processYCloudEvent(body: YCloudTemplateEvent): Promise<TemplateEventResult> {
    const event = parseYCloudTemplateEvent(body);
    if (!event) return { action: 'ignored', reason: 'incomplete-template-event' };
    return this.apply(event);
  }

  /** Aplica un evento a todas las filas de esa plantilla en los números de la WABA. */
  async apply(event: TemplateStatusEvent): Promise<TemplateEventResult> {
    const configs = await this.prisma.whatsAppConfig.findMany({
      where: { wabaId: event.wabaId, provider: event.provider, deletedAt: null },
      select: {
        id: true,
        phoneNumber: true,
        displayName: true,
        organization: { select: { name: true } },
      },
    });
    if (configs.length === 0) return this.ignored(event, 'unknown-waba');

    const templates = await this.prisma.whatsAppTemplate.findMany({
      where: {
        whatsAppConfigId: { in: configs.map((config) => config.id) },
        OR: [
          ...(event.externalId ? [{ externalId: event.externalId }] : []),
          { name: event.name, language: event.language },
        ],
      },
      select: { id: true, whatsAppConfigId: true, status: true, statusUpdatedAt: true },
    });
    // Creada en WhatsApp Manager y nunca importada: no hay nada que actualizar aquí.
    if (templates.length === 0) return this.ignored(event, 'unknown-template');

    if (event.kind === 'notice') {
      this.logger.warn('Aviso de plantilla de WhatsApp', {
        wabaId: event.wabaId,
        template: `${event.name} (${event.language})`,
        notice: event.notice,
        numbers: configs.map((config) => maskPhone(config.phoneNumber)),
      });
      return { action: 'ignored', reason: `notice:${event.notice}` };
    }

    const now = new Date();
    if (event.kind === 'category') {
      await this.prisma.whatsAppTemplate.updateMany({
        where: { id: { in: templates.map((template) => template.id) } },
        data: { category: event.category, syncedAt: now },
      });
      return { action: 'updated', templates: templates.length, changed: 0 };
    }

    // Un evento anterior al último cambio guardado llegó tarde: lo guardado es más nuevo.
    const current = templates.filter(
      (template) => !template.statusUpdatedAt || template.statusUpdatedAt <= event.occurredAt,
    );
    if (current.length === 0) return this.ignored(event, 'stale-event');

    const changed = current.filter((template) => template.status !== event.status);
    await this.prisma.$transaction(
      current.map((template) =>
        this.prisma.whatsAppTemplate.update({
          where: { id: template.id },
          data: {
            status: event.status,
            rejectionReason: event.rejectionReason,
            ...(event.category && { category: event.category }),
            syncedAt: now,
            ...(template.status !== event.status && { statusUpdatedAt: event.occurredAt }),
          },
        }),
      ),
    );

    if (changed.length > 0 && ALERT_STATUSES.has(event.status)) {
      const affected = configs.filter((config) =>
        changed.some((template) => template.whatsAppConfigId === config.id),
      );
      await this.alertTeam(event, affected, changed[0].status);
    }
    return { action: 'updated', templates: current.length, changed: changed.length };
  }

  private ignored(event: TemplateStatusEvent, reason: string): TemplateEventResult {
    this.logger.info('Evento de plantilla de WhatsApp sin efecto', {
      provider: event.provider,
      wabaId: event.wabaId,
      template: `${event.name} (${event.language})`,
      providerEvent: event.providerEvent,
      reason,
    });
    return { action: 'ignored', reason };
  }

  /**
   * Un correo por evento: son pocos (una plantilla no cambia de estado seguido) y cada uno pide una
   * acción distinta. Si el correo falla no se reintenta el webhook: el estado ya quedó guardado y
   * se ve en el panel.
   */
  private async alertTeam(
    event: Extract<TemplateStatusEvent, { kind: 'status' }>,
    configs: { phoneNumber: string; displayName: string | null; organization: { name: string } | null }[],
    previousStatus: string | null,
  ): Promise<void> {
    const targetEmail = process.env.SUPPORT_EMAIL_TO;
    const numbers = configs.map((config) => ({
      organization: config.organization?.name ?? '—',
      number: config.displayName
        ? `${config.displayName} (${maskPhone(config.phoneNumber)})`
        : maskPhone(config.phoneNumber),
    }));
    if (!targetEmail) {
      this.logger.error('Plantilla de WhatsApp rechazada o pausada, pero no hay SUPPORT_EMAIL_TO', {
        template: `${event.name} (${event.language})`,
        status: event.status,
      });
      return;
    }
    await this.emailService.sendWhatsappTemplateStatusAlert(targetEmail, {
      templateName: event.name,
      language: event.language,
      status: event.status,
      previousStatus,
      reason: event.rejectionReason,
      provider: event.provider === 'meta' ? 'Meta' : 'YCloud',
      wabaId: event.wabaId,
      numbers,
    });
  }

  private async isValidMetaSignature(
    rawBody: Buffer | undefined,
    signatureHeader: string | undefined,
    wabaIds: string[],
  ): Promise<boolean> {
    const [algorithm, signature] = (signatureHeader ?? '').split('=');
    if (!rawBody || algorithm !== 'sha256' || !signature) return false;

    const configs = await this.prisma.whatsAppConfig.findMany({
      where: { wabaId: { in: wabaIds }, provider: 'meta', deletedAt: null },
    });
    const secrets = new Set<string>();
    for (const config of configs) {
      const session = (await this.whatsappConfigService.decryptSessionData(config)) as
        | { appSecret?: unknown }
        | null;
      if (typeof session?.appSecret === 'string' && session.appSecret) secrets.add(session.appSecret);
    }

    const received = Buffer.from(signature, 'hex');
    for (const secret of secrets) {
      const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
      if (received.length === expected.length && crypto.timingSafeEqual(received, expected)) {
        return true;
      }
    }
    return false;
  }
}
