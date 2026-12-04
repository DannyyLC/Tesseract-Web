import { maskPhone } from '@/platform/common/utils/mask-phone';
import { WebhookDedupService } from '@/platform/webhooks/webhook-dedup.service';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { WhatsAppOnboardingSession } from '@tesseract/database';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger } from 'winston';
import { WhatsappConfigService } from '../whatsapp-config.service';
import { WEBHOOK_PROVIDER_YCLOUD_PARTNER } from '../whatsapp-worker.constants';
import { YCloudPartnerClient, YCloudPhoneNumber } from '../ycloud/ycloud-partner.client';
import { ycloudPartnerCustomerId } from '../ycloud/ycloud-api';
import { verifyYCloudSignature } from '../ycloud/ycloud-signature';
import {
  isBusinessAccountUpdatedEvent,
  PartnerEventResult,
  YCloudBusinessAccountUpdatedEvent,
  YCloudWabaUpdateEvent,
} from './ycloud-partner-events';
import { WhatsappEmbeddedSignupService } from './whatsapp-embedded-signup.service';

/**
 * Cuánto se espera a que el navegador reporte la WABA antes de dar un PARTNER_ADDED por ajeno al
 * flujo. El reporte llega en segundos; el margen cubre una pestaña lenta o una red mala.
 */
const CLAIM_GRACE_MS = 15 * 60 * 1000;

/** Falla transitoria: el webhook contesta 500 para que YCloud reintente (10s, 30s, 5min, ...). */
export class RetryablePartnerEventError extends Error {}

/** Respuesta HTTP del webhook, para que cualquier controller que lo reciba conteste igual. */
export interface PartnerWebhookOutcome {
  status: HttpStatus;
  body: PartnerEventResult | { received: false };
}

type WabaEventHandler = (
  event: YCloudBusinessAccountUpdatedEvent,
  wabaId: string,
) => Promise<PartnerEventResult>;

/**
 * Eventos de partner de YCloud (`whatsapp.business_account.updated`). Hoy:
 * - `PARTNER_ADDED`: cierra un alta por Embedded Signup; da de alta los números de la WABA en el
 *   workflow de la sesión.
 * - `PARTNER_REMOVED` / `PARTNER_APP_UNINSTALLED`: marca desconectados los números de la WABA.
 *
 * Un `updateEvent` nuevo es una entrada más en `handlers`, sin tocar el flujo de verificación.
 */
@Injectable()
export class YCloudPartnerEventsService {
  private readonly handlers: Partial<Record<string, WabaEventHandler>> = {
    [YCloudWabaUpdateEvent.PartnerAdded]: (event, wabaId) => this.linkWaba(event, wabaId),
    [YCloudWabaUpdateEvent.PartnerRemoved]: (event, wabaId) => this.unlinkWaba(event, wabaId),
    [YCloudWabaUpdateEvent.PartnerAppUninstalled]: (event, wabaId) =>
      this.unlinkWaba(event, wabaId),
  };

  constructor(
    private readonly embeddedSignup: WhatsappEmbeddedSignupService,
    private readonly whatsappConfigService: WhatsappConfigService,
    private readonly ycloudPartner: YCloudPartnerClient,
    private readonly webhookDedup: WebhookDedupService,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
  ) {}

  /**
   * Punto de entrada del webhook de partner (`YCloudPartnerWebhookController`): firma,
   * deduplicación y despacho.
   *
   * La firma va primero y sobre el body crudo, antes de leer nada del payload. Solo vale el
   * secreto de este endpoint: en YCloud cada endpoint tiene el suyo, y sin él nada pasa.
   */
  async processWebhook(
    rawBody: Buffer | undefined,
    signatureHeader: string | undefined,
    body: unknown,
  ): Promise<PartnerWebhookOutcome> {
    const signature = verifyYCloudSignature(rawBody?.toString('utf8') ?? '', signatureHeader, [
      process.env.Y_CLOUD_PARTNER_WEBHOOK_SECRET,
    ]);
    if (!signature.valid) {
      this.logger.warn('Webhook de partner de YCloud con firma inválida', {
        reason: signature.reason,
      });
      return { status: HttpStatus.UNAUTHORIZED, body: { received: false } };
    }

    if (!isBusinessAccountUpdatedEvent(body) || !body.id) {
      return {
        status: HttpStatus.OK,
        body: { received: true, action: 'ignored', reason: 'unsupported-event' },
      };
    }

    // YCloud reintenta ante cualquier no-2xx: sin esto un PARTNER_ADDED se procesaría dos veces.
    const isNew = await this.webhookDedup.claim(
      WEBHOOK_PROVIDER_YCLOUD_PARTNER,
      body.id,
      body.type,
    );
    if (!isNew) {
      return { status: HttpStatus.OK, body: { received: true, duplicate: true } };
    }

    try {
      const result = await this.handle(body);
      this.logger.info('Evento de partner de YCloud procesado', { eventId: body.id, ...result });
      return { status: HttpStatus.OK, body: result };
    } catch (error) {
      // Se libera el claim para que el reintento de YCloud vuelva a entrar.
      await this.webhookDedup.release(WEBHOOK_PROVIDER_YCLOUD_PARTNER, body.id);
      this.logger.error('No se pudo procesar el evento de partner de YCloud', {
        eventId: body.id,
        updateEvent: body.whatsappBusinessAccount?.updateEvent,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      return { status: HttpStatus.INTERNAL_SERVER_ERROR, body: { received: false } };
    }
  }

  /** Despacha por `updateEvent`. Público para probar la lógica sin firmar payloads. */
  async handle(event: YCloudBusinessAccountUpdatedEvent): Promise<PartnerEventResult> {
    const account = event.whatsappBusinessAccount;
    const updateEvent = account?.updateEvent ?? '';
    if (!account?.id) {
      return { received: true, action: 'ignored', reason: 'missing-waba-id' };
    }
    const handler = this.handlers[updateEvent];
    if (!handler) {
      return { received: true, action: 'ignored', reason: `unhandled-update-event:${updateEvent}` };
    }
    return handler(event, account.id);
  }

  // ─── PARTNER_ADDED ──────────────────────────────────────────────────

  private async linkWaba(
    event: YCloudBusinessAccountUpdatedEvent,
    wabaId: string,
  ): Promise<PartnerEventResult> {
    // El `partnerCustomerId` es el configurado en la consola de YCloud para la plataforma: si no
    // coincide, la vinculación no salió de nuestros links.
    const partnerCustomerId = event.whatsappBusinessAccount?.partnerCustomerId;
    if (partnerCustomerId !== ycloudPartnerCustomerId()) {
      this.logger.warn('PARTNER_ADDED con un partnerCustomerId que no es el de la plataforma', {
        reason: 'partner-customer-id-mismatch',
        wabaId,
        partnerCustomerId,
      });
      return { received: true, action: 'ignored', reason: 'partner-customer-id-mismatch' };
    }

    const resolution = await this.embeddedSignup.resolveWabaClaim(wabaId);
    switch (resolution.kind) {
      case 'unclaimed':
        return this.handleUnclaimedWaba(event, wabaId);
      case 'conflict': {
        const reason = 'waba-claimed-by-several-sessions';
        this.logger.warn('Varias sesiones reclaman la misma WABA; no se asigna a ninguna', {
          reason,
          wabaId,
          sessionIds: resolution.sessionIds,
        });
        for (const sessionId of resolution.sessionIds) {
          await this.embeddedSignup.completeSession(sessionId, {
            status: 'FAILED',
            wabaId,
            error: reason,
          });
        }
        return { received: true, action: 'ignored', reason };
      }
      case 'inactive-user': {
        const reason = 'requester-no-longer-active';
        await this.embeddedSignup.completeSession(resolution.session.id, {
          status: 'FAILED',
          wabaId,
          error: reason,
        });
        return { received: true, action: 'failed', sessionId: resolution.session.id, reason };
      }
      case 'claimed':
        return this.linkClaimedWaba(resolution.session, wabaId);
    }
  }

  /**
   * Nadie reclamó la WABA. Lo normal es que el webhook le ganó al navegador por segundos: si el
   * evento es reciente se pide reintento (YCloud reintenta a los 10 s, 30 s, 5 min...). Pasada
   * `CLAIM_GRACE_MS` se da por ajena al flujo (p. ej. vinculada desde la consola) y se deja para
   * soporte, en vez de reintentar durante horas.
   */
  private handleUnclaimedWaba(
    event: YCloudBusinessAccountUpdatedEvent,
    wabaId: string,
  ): PartnerEventResult {
    const createdAt = event.createTime ? Date.parse(event.createTime) : NaN;
    const isRecent = Number.isNaN(createdAt) || Date.now() - createdAt < CLAIM_GRACE_MS;
    if (isRecent) {
      throw new RetryablePartnerEventError(
        `La WABA ${wabaId} todavía no tiene sesión que la reclame`,
      );
    }
    this.logger.warn('PARTNER_ADDED sin sesión de alta que lo reclame', {
      reason: 'unclaimed-waba',
      wabaId,
    });
    return { received: true, action: 'ignored', reason: 'unclaimed-waba' };
  }

  private async linkClaimedWaba(
    session: WhatsAppOnboardingSession,
    wabaId: string,
  ): Promise<PartnerEventResult> {
    const phoneNumbers = await this.ycloudPartner.listPhoneNumbers(wabaId);
    if (phoneNumbers.length === 0) {
      // El número puede registrarse unos segundos después que la WABA: los reintentos de YCloud
      // cubren esa carrera.
      throw new RetryablePartnerEventError(`La WABA ${wabaId} todavía no tiene números en YCloud`);
    }

    const linked: string[] = [];
    const skipped: string[] = [];
    for (const number of phoneNumbers) {
      if (await this.linkPhoneNumber(session, wabaId, number)) linked.push(number.phoneNumber);
      else skipped.push(number.phoneNumber);
    }

    if (linked.length === 0) {
      const reason = 'phone-number-owned-by-another-organization';
      await this.embeddedSignup.completeSession(session.id, {
        status: 'FAILED',
        wabaId,
        error: reason,
      });
      return { received: true, action: 'failed', sessionId: session.id, reason };
    }

    await this.embeddedSignup.completeSession(session.id, {
      status: 'CONNECTED',
      wabaId,
      linkedPhoneNumbers: linked,
    });
    return {
      received: true,
      action: 'linked',
      sessionId: session.id,
      wabaId,
      linkedPhoneNumbers: linked,
      skippedPhoneNumbers: skipped,
    };
  }

  /**
   * Da de alta (o reconecta) un número de la WABA en la organización de la sesión. Devuelve
   * `false` si el número ya es de otra organización: no se le quita a nadie en silencio.
   */
  private async linkPhoneNumber(
    session: WhatsAppOnboardingSession,
    wabaId: string,
    number: YCloudPhoneNumber,
  ): Promise<boolean> {
    const existing = await this.whatsappConfigService.getWhatsappConfigByPhoneNumber(
      number.phoneNumber,
    );

    if (existing && existing.organizationId !== session.organizationId) {
      this.logger.warn('Número de una WABA vinculada ya registrado en otra organización', {
        reason: 'phone-number-owned-by-another-organization',
        phoneNumber: maskPhone(number.phoneNumber),
        wabaId,
        sessionId: session.id,
        existingConfigId: existing.id,
      });
      return false;
    }

    if (existing) {
      // Ya era de esta organización (alta manual previa o un reintento): se reconecta.
      if (!existing.defaultWorkflowId) {
        await this.whatsappConfigService.updateConfig(existing.id, {
          workflowId: session.workflowId,
        });
      }
      await this.whatsappConfigService.markLinkedToWaba(existing.id, wabaId);
      return true;
    }

    const created = await this.whatsappConfigService.createRecordAndgenerateWebhookSecret(
      session.organizationId,
      session.workflowId,
      number.phoneNumber,
      { displayName: number.verifiedName },
      { provider: 'ycloud' },
    );
    if (!created) {
      // `createRecord...` traga el error de la base; sin la fila no hay alta, así que se reintenta.
      throw new RetryablePartnerEventError(
        `No se pudo crear la config de ${maskPhone(number.phoneNumber)}`,
      );
    }
    await this.whatsappConfigService.markLinkedToWaba(created.id, wabaId);
    return true;
  }

  // ─── PARTNER_REMOVED / PARTNER_APP_UNINSTALLED ──────────────────────

  private async unlinkWaba(
    event: YCloudBusinessAccountUpdatedEvent,
    wabaId: string,
  ): Promise<PartnerEventResult> {
    const updateEvent = event.whatsappBusinessAccount?.updateEvent ?? '';
    const affectedConfigs = await this.whatsappConfigService.markWabaDisconnected(
      wabaId,
      `WhatsApp Business Account desvinculada (${updateEvent})`,
    );
    return { received: true, action: 'unlinked', wabaId, affectedConfigs };
  }
}
