import { phoneNumberVariants } from '@/platform/common/utils/normalize-phone';
import { PrismaService } from '@/platform/database/prisma.service';
import { Inject, Injectable } from '@nestjs/common';
import { WhatsAppOnboardingSession } from '@tesseract/database';
import {
  WhatsAppEmbeddedSignupLink,
  WhatsAppOnboardingFailureReason,
  WhatsAppOnboardingSessionView,
  WhatsAppOnboardingType,
  YCloudOnboardingLocale,
} from '@tesseract/types';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger } from 'winston';
import { ycloudPartnerCustomerId } from '../ycloud/ycloud-api';
import { YCloudPartnerClient } from '../ycloud/ycloud-partner.client';

/**
 * Cuánto tiempo después de abrir una sesión todavía se acepta su confirmación. El link vive 2 h y
 * YCloud reintenta el webhook hasta ~6 h después del primer intento: 24 h cubre ambas cosas sin
 * dejar que una sesión olvidada reclame una vinculación de días después.
 */
const SESSION_MATCH_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Motivos de fallo que sí se le dicen al cliente (ver `WhatsAppOnboardingFailureReason`). */
const PUBLIC_FAILURE_REASONS: readonly WhatsAppOnboardingFailureReason[] = ['number-limit-reached'];

export type ClaimWabaResult =
  | { ok: true; session: WhatsAppOnboardingSessionView }
  | { ok: false; reason: 'not-found' | 'already-claimed' };

/** Qué sesión reclama una WABA que YCloud confirmó como vinculada. */
export type WabaClaimResolution =
  | { kind: 'claimed'; session: WhatsAppOnboardingSession }
  /** Nadie la reclamó (todavía): el navegador puede no haber reportado aún, o es ajena al flujo. */
  | { kind: 'unclaimed' }
  /** Más de una sesión dice ser su dueña: no se le asigna a ninguna. */
  | { kind: 'conflict'; sessions: WhatsAppOnboardingSession[] }
  /** Quien abrió la sesión ya no está activo en la organización. */
  | { kind: 'inactive-user'; session: WhatsAppOnboardingSession };

/**
 * Sesiones de alta por Embedded Signup: las crea con su link de YCloud, registra la WABA que el
 * navegador reporta al terminar y la resuelve cuando el webhook la confirma
 * (`YCloudPartnerEventsService`).
 *
 * Por qué hace falta el reclamo del navegador: el `partnerCustomerId` es uno solo para toda la
 * plataforma, así que el webhook dice "se vinculó la WABA X a la cuenta de partner" pero no de
 * quién. El SDK sí le entrega el `wabaId` al navegador que hizo el alta; el webhook firmado lo
 * confirma. Una WABA nueva no tiene id antes del alta, así que nadie más puede reclamarla antes.
 */
@Injectable()
export class WhatsappEmbeddedSignupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ycloudPartner: YCloudPartnerClient,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
  ) {}

  /**
   * Abre un intento de alta con un link nuevo de YCloud. Un link vincula una sola WABA y caduca,
   * así que no se reusa uno fijo: se pide uno por intento.
   *
   * El link se pide antes de guardar la sesión: si YCloud falla no queda un intento sin link, y
   * la sesión nace con la caducidad real.
   */
  async createLink(params: {
    organizationId: string;
    workflowId: string;
    requestedByUserId: string;
    onboardingType: WhatsAppOnboardingType;
    locale?: YCloudOnboardingLocale;
  }): Promise<WhatsAppEmbeddedSignupLink> {
    const link = await this.ycloudPartner.createOnboardingLink({
      partnerCustomerId: ycloudPartnerCustomerId(),
      onboardingType: params.onboardingType,
      locale: params.locale,
    });
    const expiresAt = new Date(link.expiresAt);

    const session = await this.prisma.whatsAppOnboardingSession.create({
      data: {
        organizationId: params.organizationId,
        workflowId: params.workflowId,
        requestedByUserId: params.requestedByUserId,
        onboardingType: params.onboardingType,
        linkExpiresAt: expiresAt,
      },
    });

    this.logger.info('Link de Embedded Signup creado', {
      sessionId: session.id,
      organizationId: params.organizationId,
      onboardingType: params.onboardingType,
    });
    return {
      sessionId: session.id,
      onboardingUrl: link.onboardingUrl,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * Registra la WABA y el número que el SDK reportó al navegador (`onStatus` con `CONNECTED`).
   * Idempotente con el mismo `wabaId`; una sesión que ya reclamó otra WABA no se reasigna. Una
   * sesión ya cerrada se devuelve tal cual (el webhook pudo llegar después del reclamo y antes de
   * este reintento del navegador).
   */
  async claimWaba(
    organizationId: string,
    sessionId: string,
    claim: { wabaId: string; phoneNumberId: string },
  ): Promise<ClaimWabaResult> {
    const session = await this.prisma.whatsAppOnboardingSession.findFirst({
      where: { id: sessionId, organizationId },
    });
    if (!session) return { ok: false, reason: 'not-found' };

    if (session.claimedWabaId && session.claimedWabaId !== claim.wabaId) {
      this.logger.warn('Sesión de alta que intenta reclamar una segunda WABA', {
        sessionId,
        claimedWabaId: session.claimedWabaId,
        attemptedWabaId: claim.wabaId,
      });
      return { ok: false, reason: 'already-claimed' };
    }
    if (session.claimedWabaId || session.status !== 'PENDING') {
      return { ok: true, session: toSessionView(session) };
    }

    const updated = await this.prisma.whatsAppOnboardingSession.update({
      where: { id: sessionId },
      data: {
        claimedWabaId: claim.wabaId,
        claimedPhoneNumberId: claim.phoneNumberId,
        claimedAt: new Date(),
      },
    });
    return { ok: true, session: toSessionView(updated) };
  }

  /**
   * La sesión pendiente que reclamó esta WABA, dentro de `SESSION_MATCH_WINDOW_MS`. Se exige un
   * único reclamo: con dos, alguien está reclamando una WABA que no es suya y no se decide a
   * ciegas. Además quien abrió la sesión debe seguir activo en su organización.
   */
  async resolveWabaClaim(wabaId: string): Promise<WabaClaimResolution> {
    const candidates = await this.prisma.whatsAppOnboardingSession.findMany({
      where: {
        claimedWabaId: wabaId,
        status: 'PENDING',
        createdAt: { gte: new Date(Date.now() - SESSION_MATCH_WINDOW_MS) },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (candidates.length === 0) return { kind: 'unclaimed' };
    if (candidates.length > 1) {
      return { kind: 'conflict', sessions: candidates };
    }

    const session = candidates[0];
    const member = await this.prisma.user.findFirst({
      where: {
        id: session.requestedByUserId,
        organizationId: session.organizationId,
        isActive: true,
        deletedAt: null,
      },
      select: { id: true },
    });
    return member ? { kind: 'claimed', session } : { kind: 'inactive-user', session };
  }

  /** Si alguna sesión ya cerró el alta de esta WABA como CONNECTED. */
  async hasConnectedSession(wabaId: string): Promise<boolean> {
    const count = await this.prisma.whatsAppOnboardingSession.count({
      where: { wabaId, status: 'CONNECTED' },
    });
    return count > 0;
  }

  /**
   * La sesión, si todavía puede reconciliarse: de esta organización, pendiente, con una WABA
   * reclamada y dentro de `SESSION_MATCH_WINDOW_MS` (la misma ventana que acepta el webhook).
   */
  async findReconcilableSession(
    organizationId: string,
    sessionId: string,
  ): Promise<WhatsAppOnboardingSession | null> {
    return this.prisma.whatsAppOnboardingSession.findFirst({
      where: {
        id: sessionId,
        organizationId,
        status: 'PENDING',
        claimedWabaId: { not: null },
        createdAt: { gte: new Date(Date.now() - SESSION_MATCH_WINDOW_MS) },
      },
    });
  }

  /**
   * Si la WABA ya está ligada a otra organización: por una config (borrada o no) o por una sesión
   * que la reclamó o la cerró. Es lo que impide que reclamar un `wabaId` ajeno, sin el webhook de
   * por medio, sirva para llevarse sus números.
   */
  async isWabaTiedToAnotherOrganization(wabaId: string, organizationId: string): Promise<boolean> {
    const [configs, sessions] = await Promise.all([
      this.prisma.whatsAppConfig.count({
        where: { wabaId, organizationId: { not: organizationId } },
      }),
      this.prisma.whatsAppOnboardingSession.count({
        where: {
          organizationId: { not: organizationId },
          OR: [{ wabaId }, { claimedWabaId: wabaId }],
        },
      }),
    ]);
    return configs > 0 || sessions > 0;
  }

  /**
   * Si la WABA ya es de esta organización: algún número suyo (vivo o borrado) ya está ligado a ella,
   * una sesión de aquí ya la cerró, o alguno de los números que YCloud lista para ella ya está
   * registrado aquí (clientes dados de alta a mano antes del Embedded Signup).
   *
   * Es la condición para que la reconciliación cierre un alta sin el webhook: sin ella, reclamar el
   * id de una WABA ajena bastaría para quedarse con sus números (YCloud lista los de cualquier WABA
   * de nuestra cuenta de partner, no solo los del cliente que acaba de vincular la suya).
   */
  async isWabaKnownToOrganization(
    wabaId: string,
    organizationId: string,
    phoneNumbers: string[],
  ): Promise<boolean> {
    const variants = [...new Set(phoneNumbers.flatMap((number) => phoneNumberVariants(number)))];
    const [byWaba, bySession, byPhone] = await Promise.all([
      this.prisma.whatsAppConfig.count({ where: { wabaId, organizationId } }),
      this.prisma.whatsAppOnboardingSession.count({
        where: { wabaId, organizationId, status: 'CONNECTED' },
      }),
      variants.length > 0
        ? this.prisma.whatsAppConfig.count({
            where: { organizationId, phoneNumber: { in: variants } },
          })
        : Promise.resolve(0),
    ]);
    return byWaba > 0 || bySession > 0 || byPhone > 0;
  }

  /** Cierra la sesión con lo que confirmó el webhook. Lanza si la base falla. */
  async completeSession(
    sessionId: string,
    result: {
      status: 'CONNECTED' | 'FAILED';
      wabaId: string;
      linkedPhoneNumbers?: string[];
      error?: string;
    },
  ): Promise<void> {
    await this.prisma.whatsAppOnboardingSession.update({
      where: { id: sessionId },
      data: {
        status: result.status,
        wabaId: result.wabaId,
        linkedPhoneNumbers: result.linkedPhoneNumbers ?? [],
        error: result.error ?? null,
        completedAt: new Date(),
      },
    });
  }

  /** La sesión, solo si es de esta organización: una ajena se contesta igual que una inexistente. */
  async getSession(
    organizationId: string,
    sessionId: string,
  ): Promise<WhatsAppOnboardingSessionView | null> {
    const session = await this.prisma.whatsAppOnboardingSession.findFirst({
      where: { id: sessionId, organizationId },
    });
    if (!session) return null;
    return toSessionView(session, await this.findAssignedWorkflow(session));
  }

  /**
   * Si el número que se conectó vive en otro workflow de la organización (ya existía ahí y se
   * reconectó sin moverlo), ese workflow.
   */
  private async findAssignedWorkflow(
    session: WhatsAppOnboardingSession,
  ): Promise<{ id: string; name: string } | null> {
    const phoneNumber = session.linkedPhoneNumbers[0];
    if (session.status !== 'CONNECTED' || !phoneNumber) return null;
    const config = await this.prisma.whatsAppConfig.findFirst({
      where: { organizationId: session.organizationId, phoneNumber, deletedAt: null },
      select: { defaultWorkflow: { select: { id: true, name: true } } },
    });
    const workflow = config?.defaultWorkflow;
    return workflow && workflow.id !== session.workflowId ? workflow : null;
  }
}

/**
 * Lo que ve la UI de una sesión. El `error` interno no sale: solo los motivos que el cliente puede
 * resolver (`PUBLIC_FAILURE_REASONS`).
 */
export function toSessionView(
  session: WhatsAppOnboardingSession,
  assignedWorkflow: { id: string; name: string } | null = null,
): WhatsAppOnboardingSessionView {
  const failureReason =
    session.status === 'FAILED' &&
    PUBLIC_FAILURE_REASONS.includes(session.error as WhatsAppOnboardingFailureReason)
      ? (session.error as WhatsAppOnboardingFailureReason)
      : null;
  return {
    id: session.id,
    onboardingType: session.onboardingType,
    status: session.status,
    wabaId: session.wabaId,
    linkedPhoneNumbers: session.linkedPhoneNumbers,
    failureReason,
    assignedWorkflow,
    completedAt: session.completedAt?.toISOString() ?? null,
  };
}
