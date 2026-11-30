import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@/platform/database/prisma.service';
import { ToolsService } from '@/automation/tools/core/tools.service';
import { CfdiRetryService } from '@/billing/invoice/cfdi-retry.service';

/**
 * Código de las acciones de mantenimiento de la plataforma: es lo que ejecuta cada evento
 * `PLATFORM_INTERNAL` (ver `PLATFORM_INTERNAL_EVENTS` y `ScheduledEventsSystemActionsService`). El
 * horario vive en el evento y se administra desde el panel de super admin; el qué hace, aquí. Una
 * acción nueva necesita código: se agrega aquí y al catálogo, y el despachador la da de alta sola.
 *
 * El cierre de conversaciones inactivas no vive aquí: es el evento obligatorio por organización
 * (`CLOSE_INACTIVE_CONVERSATIONS`).
 */
@Injectable()
export class PlatformMaintenanceService {
  private readonly logger = new Logger(PlatformMaintenanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly toolsService: ToolsService,
    private readonly cfdiRetryService: CfdiRetryService,
  ) {}

  async runVerificationCleanup(): Promise<number> {
    const result = await this.prisma.userVerification.deleteMany({
      where: {
        expiresAt: { lt: new Date() },
      },
    });
    return result?.count ?? 0;
  }

  async runRefreshTokenCleanup(): Promise<number> {
    // Delete expired tokens OR revoked tokens older than 7 days
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    const result = await this.prisma.refreshToken.deleteMany({
      where: {
        OR: [
          { expiresAt: { lt: new Date() } }, // Expired
          { revokedAt: { lt: sevenDaysAgo } }, // Revoked > 7 days ago
        ],
      },
    });

    if (result.count > 0) {
      this.logger.log(`Token Cleanup: Deleted ${result.count} expired/revoked refresh tokens`);
    }
    return result.count;
  }

  async runProcessedWebhookEventCleanup(): Promise<number> {
    // Los claims de deduplicación solo sirven mientras el proveedor pueda
    // reintentar. Stripe reintenta hasta 3 días; 30 da margen de sobra.
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const result = await this.prisma.processedWebhookEvent.deleteMany({
      where: {
        processedAt: { lt: thirtyDaysAgo },
      },
    });

    if (result.count > 0) {
      this.logger.log(`Webhook Cleanup: Deleted ${result.count} processed webhook events`);
    }
    return result.count;
  }

  async runNotificationCleanup(): Promise<number> {
    // Auto-soft-delete read notifications older than 30 days to clear the user's feed
    // but keep them in the database for history/audit.
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const result = await this.prisma.userNotification.updateMany({
      where: {
        isRead: true,
        createdAt: { lt: thirtyDaysAgo },
        deletedAt: null,
      },
      data: {
        deletedAt: new Date(),
      },
    });

    if (result.count > 0) {
      this.logger.log(
        `Notification Auto-Archive: Soft-deleted ${result.count} old read notifications`,
      );
    }
    return result.count;
  }

  async runToolCredentialProbe(): Promise<number> {
    // Detecta credenciales revocadas antes de que las descubra un cliente a
    // media conversación. `probeAllCredentials` marca EXPIRED_AUTH y notifica
    // por su cuenta; aquí solo se dispara y se registra el barrido.
    try {
      const probed = await this.toolsService.probeAllCredentials();
      this.logger.log(`Tool Credential Probe: checked ${probed} connected tool(s)`);
      return probed;
    } catch (error) {
      this.logger.error(`Tool Credential Probe failed: ${(error as Error).message}`);
      return 0;
    }
  }

  async runCfdiRetrySweep(): Promise<number> {
    // Red de seguridad del timbrado. Si el CFDI falla en el momento del cobro y nadie pulsa
    // el botón del panel, esa factura no sale nunca — y una factura de enero sin timbrar en
    // enero se convierte en un problema del contador, porque corregirla después del cierre
    // exige cancelar ante el SAT.
    //
    // `retryPending` decide a quién toca y agrupa el aviso; aquí solo se dispara y se registra.
    try {
      const result = await this.cfdiRetryService.retryPending();
      if (result.attempted > 0) {
        this.logger.log(
          `CFDI Retry: ${result.attempted} intentadas, ${result.stamped} timbradas, ${result.failed} fallidas`,
        );
      }
      return result.attempted;
    } catch (error) {
      this.logger.error(`CFDI Retry failed: ${(error as Error).message}`);
      return 0;
    }
  }
}
