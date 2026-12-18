import { AuditService } from '@/platform/audit/audit.service';
import { maskPhone } from '@/platform/common/utils/mask-phone';
import { WebhookDedupService } from '@/platform/webhooks/webhook-dedup.service';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Prisma, WhatsAppOnboardingSession } from '@tesseract/database';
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
import {
  isYCloudTemplateEvent,
  YCloudTemplateEvent,
} from '../templates/status-events/template-status-event';
import { WhatsappTemplateStatusEventsService } from '../templates/status-events/whatsapp-template-status-events.service';

/**
 * Cuánto se espera a que el navegador reporte la WABA antes de dar un PARTNER_ADDED por ajeno al
 * flujo. El reporte llega en segundos; el margen cubre una pestaña lenta o una red mala.
 */
const CLAIM_GRACE_MS = 15 * 60 * 1000;

/**
 * Cada cuánto, como mucho, la consulta de una sesión pendiente vuelve a preguntarle a YCloud si
 * la WABA ya está vinculada. La UI consulta cada 3 s; YCloud no necesita oírlo tan seguido.
 */
const RECONCILE_INTERVAL_MS = 30 * 1000;

/** Recurso de la bitácora para lo que hace el alta sobre los números (lo ve el cliente). */
const AUDIT_RESOURCE = 'whatsapp-config';

/** Cómo quedó el número de un alta. */
type LinkOutcome =
  | { kind: 'reconnected' | 'restored' | 'created'; configId: string }
  | { kind: 'owned-by-another-organization' }
  | { kind: 'limit-reached' };

/** Acción de bitácora según cómo quedó el número ("Conectó", "Restauró", "Creó"). */
const AUDIT_ACTION_BY_LINK: Record<'reconnected' | 'restored' | 'created', string> = {
  reconnected: 'link',
  restored: 'restore',
  created: 'create',
};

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
 * - `PARTNER_ADDED` / `PARTNER_APP_INSTALLED`: cierra un alta por Embedded Signup; da de alta los
 *   números de la WABA en el workflow de la sesión. El segundo es el que manda la coexistencia.
 * - `PARTNER_REMOVED` / `PARTNER_APP_UNINSTALLED`: marca desconectados los números de la WABA.
 *
 * Un `updateEvent` nuevo es una entrada más en `handlers`, sin tocar el flujo de verificación.
 *
 * Además, `reconcileSession` cierra un alta sin esperar al webhook cuando YCloud ya muestra la WABA
 * reclamada: cubre el evento que no llega (una WABA que ya estaba vinculada no lo vuelve a mandar)
 * o que se perdió.
 */
@Injectable()
export class YCloudPartnerEventsService {
  /** Último intento de reconciliación por sesión, para no consultar YCloud en cada sondeo. */
  private readonly reconcileAttempts = new Map<string, number>();

  private readonly handlers: Partial<Record<string, WabaEventHandler>> = {
    [YCloudWabaUpdateEvent.PartnerAdded]: (event, wabaId) => this.linkWaba(event, wabaId),
    [YCloudWabaUpdateEvent.PartnerAppInstalled]: (event, wabaId) => this.linkWaba(event, wabaId),
    [YCloudWabaUpdateEvent.PartnerRemoved]: (event, wabaId) => this.unlinkWaba(event, wabaId),
    [YCloudWabaUpdateEvent.PartnerAppUninstalled]: (event, wabaId) =>
      this.unlinkWaba(event, wabaId),
  };

  constructor(
    private readonly embeddedSignup: WhatsappEmbeddedSignupService,
    private readonly whatsappConfigService: WhatsappConfigService,
    private readonly ycloudPartner: YCloudPartnerClient,
    private readonly webhookDedup: WebhookDedupService,
    private readonly auditService: AuditService,
    private readonly templateStatusEvents: WhatsappTemplateStatusEventsService,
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

    // Estado y categoría de plantillas: mismo endpoint, misma firma, misma deduplicación por `id`.
    if (isYCloudTemplateEvent(body) && body.id) {
      return this.processTemplateEvent(body);
    }

    if (!isBusinessAccountUpdatedEvent(body) || !body.id) {
      this.logger.warn('Webhook de partner de YCloud ignorado', {
        reason: 'unsupported-event',
        payload: body,
      });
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
      if ('action' in result && result.action === 'ignored') {
        // El claim de deduplicación se queda: YCloud no lo vuelve a mandar. El payload completo en
        // el log es lo único que permite reprocesarlo a mano si el motivo resulta ser un hueco nuestro.
        this.logger.warn('Evento de partner de YCloud ignorado', {
          eventId: body.id,
          reason: result.reason,
          payload: body,
        });
      } else {
        this.logger.info('Evento de partner de YCloud procesado', { eventId: body.id, ...result });
      }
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

  /** Un evento de plantilla ya firmado: deduplica y lo aplica; si falla, YCloud reintenta. */
  private async processTemplateEvent(body: YCloudTemplateEvent): Promise<PartnerWebhookOutcome> {
    const isNew = await this.webhookDedup.claim(WEBHOOK_PROVIDER_YCLOUD_PARTNER, body.id, body.type);
    if (!isNew) {
      return { status: HttpStatus.OK, body: { received: true, duplicate: true } };
    }
    try {
      const result = await this.templateStatusEvents.processYCloudEvent(body);
      this.logger.info('Evento de plantilla de YCloud procesado', { eventId: body.id, ...result });
      return { status: HttpStatus.OK, body: { received: true, action: 'template', result } };
    } catch (error) {
      await this.webhookDedup.release(WEBHOOK_PROVIDER_YCLOUD_PARTNER, body.id);
      this.logger.error('No se pudo procesar el evento de plantilla de YCloud', {
        eventId: body.id,
        type: body.type,
        error: error instanceof Error ? error.message : String(error),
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

  // ─── PARTNER_ADDED / PARTNER_APP_INSTALLED ──────────────────────────

  private async linkWaba(
    event: YCloudBusinessAccountUpdatedEvent,
    wabaId: string,
  ): Promise<PartnerEventResult> {
    // El `partnerCustomerId` es el configurado en la consola de YCloud para la plataforma: si no
    // coincide, la vinculación no salió de nuestros links. Partner Direct Link lo documenta para
    // `PARTNER_ADDED`; en `PARTNER_APP_INSTALLED` puede no venir, y entonces lo que liga la WABA
    // con una sesión es solo el reclamo del navegador. Si viene, tiene que coincidir.
    const account = event.whatsappBusinessAccount;
    const partnerCustomerId = account?.partnerCustomerId;
    const mayOmitCustomerId = account?.updateEvent === YCloudWabaUpdateEvent.PartnerAppInstalled;
    const customerIdOk =
      partnerCustomerId === ycloudPartnerCustomerId() ||
      (mayOmitCustomerId && !partnerCustomerId);
    if (!customerIdOk) {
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
        // Un alta puede confirmarse por dos eventos (PARTNER_ADDED y PARTNER_APP_INSTALLED) o por
        // la reconciliación antes que el webhook: si ya hay una sesión CONNECTED con esta WABA, no
        // hay nada que esperar ni reintentar.
        if (await this.embeddedSignup.hasConnectedSession(wabaId)) {
          return { received: true, action: 'ignored', reason: 'already-linked' };
        }
        return this.handleUnclaimedWaba(event, wabaId);
      case 'conflict': {
        const reason = 'waba-claimed-by-several-sessions';
        this.logger.warn('Varias sesiones reclaman la misma WABA; no se asigna a ninguna', {
          reason,
          wabaId,
          sessionIds: resolution.sessions.map((session) => session.id),
        });
        for (const session of resolution.sessions) {
          await this.failSession(session, wabaId, reason);
        }
        return { received: true, action: 'ignored', reason };
      }
      case 'inactive-user':
        return this.failSession(resolution.session, wabaId, 'requester-no-longer-active');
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
    this.logger.warn('Vinculación de WABA sin sesión de alta que la reclame', {
      reason: 'unclaimed-waba',
      updateEvent: event.whatsappBusinessAccount?.updateEvent,
      wabaId,
    });
    return { received: true, action: 'ignored', reason: 'unclaimed-waba' };
  }

  /**
   * Da de alta el número que el cliente eligió en la ventana de Meta (`claimedPhoneNumberId`), y
   * solo ese: la WABA puede tener otros números que el cliente no quiso vincular. Cierra la sesión
   * y deja constancia en la bitácora.
   */
  private async linkClaimedWaba(
    session: WhatsAppOnboardingSession,
    wabaId: string,
    knownPhoneNumbers?: YCloudPhoneNumber[],
  ): Promise<PartnerEventResult> {
    if (!session.claimedPhoneNumberId) {
      // Las sesiones nuevas siempre lo traen (el reclamo lo exige); esto cubre las anteriores.
      return this.failSession(session, wabaId, 'missing-phone-number-id');
    }

    const phoneNumbers = knownPhoneNumbers ?? (await this.ycloudPartner.listPhoneNumbers(wabaId));
    const selected = phoneNumbers.find((number) => number.id === session.claimedPhoneNumberId);
    if (!selected) {
      // El número puede registrarse unos segundos después que la WABA: los reintentos de YCloud
      // cubren esa carrera.
      throw new RetryablePartnerEventError(
        `La WABA ${wabaId} todavía no lista el número elegido en YCloud`,
      );
    }

    const outcome = await this.linkPhoneNumber(session, wabaId, selected);
    if (outcome.kind === 'owned-by-another-organization' || outcome.kind === 'limit-reached') {
      const reason =
        outcome.kind === 'limit-reached'
          ? 'number-limit-reached'
          : 'phone-number-owned-by-another-organization';
      return this.failSession(session, wabaId, reason, selected.phoneNumber);
    }

    await this.embeddedSignup.completeSession(session.id, {
      status: 'CONNECTED',
      wabaId,
      linkedPhoneNumbers: [selected.phoneNumber],
    });
    await this.auditService.recordSystem({
      organizationId: session.organizationId,
      action: AUDIT_ACTION_BY_LINK[outcome.kind],
      resource: AUDIT_RESOURCE,
      resourceId: outcome.configId,
      success: true,
      metadata: this.auditMetadata(session, wabaId, selected.phoneNumber),
    });
    return {
      received: true,
      action: 'linked',
      sessionId: session.id,
      wabaId,
      phoneNumber: selected.phoneNumber,
      link: outcome.kind,
    };
  }

  /** Cierra la sesión como fallida y lo registra en la bitácora con el motivo real. */
  private async failSession(
    session: WhatsAppOnboardingSession,
    wabaId: string,
    reason: string,
    phoneNumber?: string,
  ): Promise<PartnerEventResult> {
    await this.embeddedSignup.completeSession(session.id, { status: 'FAILED', wabaId, error: reason });
    await this.auditService.recordSystem({
      organizationId: session.organizationId,
      action: 'link',
      resource: AUDIT_RESOURCE,
      resourceId: null,
      success: false,
      errorMessage: reason,
      metadata: this.auditMetadata(session, wabaId, phoneNumber),
    });
    return { received: true, action: 'failed', sessionId: session.id, reason };
  }

  /**
   * Lo que identifica el alta en la bitácora: de qué sesión salió, quién la abrió y qué WABA y
   * número confirmó YCloud. El teléfono va enmascarado, como en los logs.
   */
  private auditMetadata(
    session: WhatsAppOnboardingSession,
    wabaId: string,
    phoneNumber?: string,
  ): Prisma.InputJsonValue {
    return {
      sessionId: session.id,
      requestedByUserId: session.requestedByUserId,
      workflowId: session.workflowId,
      wabaId,
      ...(phoneNumber && { phoneNumber: maskPhone(phoneNumber) }),
    };
  }

  /**
   * Da de alta el número en la organización de la sesión:
   * - vivo en esta organización: se reconecta sin moverlo de su workflow (la UI avisa dónde está);
   * - vivo en otra organización: no se le quita a nadie;
   * - borrado en esta organización: se restaura con sus plantillas e historial;
   * - nuevo: se crea.
   * Restaurar y crear cuentan contra el tope de números de la organización; reconectar no.
   */
  private async linkPhoneNumber(
    session: WhatsAppOnboardingSession,
    wabaId: string,
    number: YCloudPhoneNumber,
  ): Promise<LinkOutcome> {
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
      return { kind: 'owned-by-another-organization' };
    }

    if (existing) {
      // Ya era de esta organización (alta manual previa, reconexión o un reintento). Solo se le
      // asigna el workflow de la sesión si no tenía ninguno.
      if (!existing.defaultWorkflowId) {
        await this.whatsappConfigService.updateConfig(existing.id, {
          workflowId: session.workflowId,
        });
      }
      await this.whatsappConfigService.markLinkedToWaba(existing.id, wabaId);
      return { kind: 'reconnected', configId: existing.id };
    }

    const quota = await this.whatsappConfigService.getNumberQuota(session.organizationId);
    if (quota.limit !== -1 && quota.used >= quota.limit) {
      this.logger.warn('Alta de número rechazada por el tope del plan', {
        reason: 'number-limit-reached',
        sessionId: session.id,
        organizationId: session.organizationId,
        ...quota,
      });
      return { kind: 'limit-reached' };
    }

    const deleted = await this.whatsappConfigService.findDeletedInOrganization(
      session.organizationId,
      number.phoneNumber,
    );
    if (deleted) {
      await this.whatsappConfigService.restoreRecord(deleted.id, {
        workflowId: session.workflowId,
        approved: true,
        presentation: { displayName: number.verifiedName },
      });
      await this.whatsappConfigService.markLinkedToWaba(deleted.id, wabaId);
      return { kind: 'restored', configId: deleted.id };
    }

    const created = await this.whatsappConfigService.createRecordAndgenerateWebhookSecret(
      session.organizationId,
      session.workflowId,
      number.phoneNumber,
      { displayName: number.verifiedName },
      { provider: 'ycloud' },
      // La propiedad del número la probó Meta: su dueño inició sesión y lo vinculó.
      true,
    );
    if (!created) {
      // `createRecord...` traga el error de la base (p. ej. otra entrega del mismo evento creó la
      // fila un instante antes); sin la fila no hay alta, así que se reintenta.
      throw new RetryablePartnerEventError(
        `No se pudo crear la config de ${maskPhone(number.phoneNumber)}`,
      );
    }
    await this.whatsappConfigService.markLinkedToWaba(created.id, wabaId);
    return { kind: 'created', configId: created.id };
  }

  // ─── Reconciliación ─────────────────────────────────────────────────

  /**
   * Cierra una sesión reclamada sin esperar al webhook. Cubre los dos huecos del webhook: una WABA
   * que ya estaba vinculada no vuelve a mandar el evento (repetir el alta, o un cliente dado de alta
   * a mano antes del Embedded Signup), y un evento perdido no se reenvía.
   *
   * Solo procede si la WABA **ya es de esta organización** (`isWabaKnownToOrganization`). El
   * reclamo lo manda el navegador y se puede inventar, y YCloud lista los números de cualquier WABA
   * de nuestra cuenta de partner: sin esa condición, reclamar el id de una WABA ajena bastaría para
   * quedarse con sus números, o para saber si están registrados en otra organización. Una WABA
   * nueva para esta organización espera siempre el webhook firmado.
   *
   * Nunca lanza: es un atajo, y si falla el webhook sigue siendo el camino normal. Devuelve
   * `true` si cerró la sesión (CONNECTED o FAILED).
   *
   * @param force Ignora el intervalo mínimo entre intentos (al recibir el reclamo del navegador).
   */
  async reconcileSession(
    organizationId: string,
    sessionId: string,
    { force = false }: { force?: boolean } = {},
  ): Promise<boolean> {
    if (!force && !this.takeReconcileSlot(sessionId)) return false;
    if (force) this.reconcileAttempts.set(sessionId, Date.now());

    try {
      const session = await this.embeddedSignup.findReconcilableSession(organizationId, sessionId);
      const wabaId = session?.claimedWabaId;
      if (!wabaId) return false;

      if (await this.embeddedSignup.isWabaTiedToAnotherOrganization(wabaId, organizationId)) {
        this.logger.warn('No se reconcilia una WABA ligada a otra organización', {
          reason: 'waba-owned-by-another-organization',
          sessionId,
          wabaId,
        });
        return false;
      }

      // Las mismas reglas que el webhook: un único reclamo y quien lo abrió sigue activo. Un
      // conflicto o un usuario inactivo se dejan al webhook, que cierra la sesión como fallida.
      const resolution = await this.embeddedSignup.resolveWabaClaim(wabaId);
      if (resolution.kind !== 'claimed' || resolution.session.id !== sessionId) return false;

      const phoneNumbers = await this.ycloudPartner.listPhoneNumbers(wabaId);
      if (phoneNumbers.length === 0) return false;

      const known = await this.embeddedSignup.isWabaKnownToOrganization(
        wabaId,
        organizationId,
        phoneNumbers.map((number) => number.phoneNumber),
      );
      if (!known) return false;

      const result = await this.linkClaimedWaba(resolution.session, wabaId, phoneNumbers);
      this.logger.info('Alta de Embedded Signup reconciliada contra YCloud', {
        sessionId,
        ...result,
      });
      return true;
    } catch (error) {
      this.logger.warn('No se pudo reconciliar la sesión de Embedded Signup', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /** `true` si toca intentar; de paso registra el intento y poda entradas viejas. */
  private takeReconcileSlot(sessionId: string): boolean {
    const now = Date.now();
    const last = this.reconcileAttempts.get(sessionId);
    if (last !== undefined && now - last < RECONCILE_INTERVAL_MS) return false;
    this.reconcileAttempts.set(sessionId, now);
    if (this.reconcileAttempts.size > 1000) {
      for (const [id, at] of this.reconcileAttempts) {
        if (now - at > RECONCILE_INTERVAL_MS) this.reconcileAttempts.delete(id);
      }
    }
    return true;
  }

  // ─── PARTNER_REMOVED / PARTNER_APP_UNINSTALLED ──────────────────────

  private async unlinkWaba(
    event: YCloudBusinessAccountUpdatedEvent,
    wabaId: string,
  ): Promise<PartnerEventResult> {
    const updateEvent = event.whatsappBusinessAccount?.updateEvent ?? '';
    const affected = await this.whatsappConfigService.markWabaDisconnected(
      wabaId,
      `WhatsApp Business Account desvinculada (${updateEvent})`,
    );
    for (const config of affected) {
      await this.auditService.recordSystem({
        organizationId: config.organizationId,
        action: 'disconnect',
        resource: AUDIT_RESOURCE,
        resourceId: config.id,
        success: true,
        metadata: { wabaId, updateEvent, phoneNumber: maskPhone(config.phoneNumber) },
      });
    }
    return { received: true, action: 'unlinked', wabaId, affectedConfigs: affected.length };
  }
}
