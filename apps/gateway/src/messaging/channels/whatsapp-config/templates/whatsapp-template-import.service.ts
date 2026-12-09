import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { WhatsAppConfig } from '@tesseract/database';
import { WhatsAppTemplateImportSummary } from '@tesseract/types';
import { isAxiosError } from 'axios';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger } from 'winston';
import { PrismaService } from '@/platform/database/prisma.service';
import { httpErrorDetail } from '@/platform/common/utils/error-message';
import { normalizePhone } from '@/platform/common/utils/normalize-phone';
import { maskPhone } from '@/platform/common/utils/mask-phone';
import { WhatsappConfigService } from '../whatsapp-config.service';
import { MetaGraphClient } from '../meta/meta-graph.client';
import { YCloudPartnerClient } from '../ycloud/ycloud-partner.client';
import { MetaSessionData } from '../whatsapp-session-data';
import { isSupportedWhatsAppProvider } from '../transporters/wb-transporter.interface';
import { RawRemoteTemplate, RemoteTemplate, normalizeRemoteTemplate } from './remote-template';
import { planTemplateImport } from './template-import-plan';

/** Un id de WABA es numérico. Se valida antes de meterlo en una URL. */
export const WABA_ID_PATTERN = /^\d{5,25}$/;

/**
 * Trae las plantillas de la WABA de un número y las guarda en `WhatsAppTemplate`. Lo usa el super
 * admin: el equipo administra las plantillas de todos los clientes, así que no depende de que el
 * cliente las capture.
 *
 * Antes de escribir nada confirma que el número pertenece a esa WABA: un `wabaId` mal capturado
 * traería las plantillas de otro negocio.
 */
@Injectable()
export class WhatsappTemplateImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly whatsappConfigService: WhatsappConfigService,
    private readonly metaGraph: MetaGraphClient,
    private readonly ycloudPartner: YCloudPartnerClient,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
  ) {}

  async importTemplates(configId: string): Promise<WhatsAppTemplateImportSummary> {
    const config = await this.whatsappConfigService.getWhatsappConfigById(configId);
    if (!config) throw new NotFoundException('WhatsApp config not found');

    const wabaId = config.wabaId?.trim();
    if (!wabaId) {
      throw new BadRequestException('The number has no WhatsApp Business Account ID (wabaId)');
    }
    if (!WABA_ID_PATTERN.test(wabaId)) {
      throw new BadRequestException('The saved wabaId is not a valid WhatsApp Business Account ID');
    }

    const raw = await this.fetchRemote(config, wabaId);
    const remotes = raw
      .map(normalizeRemoteTemplate)
      .filter((template): template is RemoteTemplate => template !== null);

    // Una WABA sin plantillas (o una respuesta vacía por un error del proveedor) desactivaría todo
    // lo guardado. No se toca nada: es más probable un problema que una WABA vaciada a propósito.
    if (remotes.length === 0) {
      throw new BadRequestException('The WhatsApp Business Account returned no templates');
    }

    const locals = await this.prisma.whatsAppTemplate.findMany({
      where: { whatsAppConfigId: configId },
      select: {
        id: true,
        name: true,
        language: true,
        variables: true,
        isActive: true,
        parameterFormat: true,
      },
    });

    const plan = planTemplateImport(locals, remotes, new Date());

    await this.prisma.$transaction([
      ...plan.creates.map((data) =>
        this.prisma.whatsAppTemplate.create({ data: { ...data, whatsAppConfigId: configId } }),
      ),
      ...plan.updates.map(({ id, data }) =>
        this.prisma.whatsAppTemplate.update({ where: { id }, data }),
      ),
      ...(plan.deactivations.length > 0
        ? [
            this.prisma.whatsAppTemplate.updateMany({
              where: { id: { in: plan.deactivations }, whatsAppConfigId: configId },
              data: { isActive: false },
            }),
          ]
        : []),
    ]);

    const { summary } = plan;
    this.logger.info(
      `Plantillas importadas para ${maskPhone(config.phoneNumber)} (${config.provider}): ` +
        `${summary.total} en la WABA, ${summary.created.length} nuevas, ` +
        `${summary.updated.length} actualizadas, ${summary.deactivated.length} desactivadas, ` +
        `${summary.unsupported.length} no soportadas`,
    );
    return summary;
  }

  /** Plantillas crudas de la WABA, tras confirmar que el número es de ella. */
  private async fetchRemote(config: WhatsAppConfig, wabaId: string): Promise<RawRemoteTemplate[]> {
    if (!isSupportedWhatsAppProvider(config.provider)) {
      throw new BadRequestException(`Unsupported WhatsApp provider: ${config.provider}`);
    }

    try {
      if (config.provider === 'meta') {
        const session = (await this.whatsappConfigService.decryptSessionData(
          config,
        )) as Partial<MetaSessionData> | null;
        const accessToken = session?.accessToken;
        const phoneNumberId = session?.phoneNumberId;
        if (!accessToken || !phoneNumberId) {
          throw new BadRequestException('The Meta number is missing its access token or phone number ID');
        }

        const phoneNumberIds = await this.metaGraph.listPhoneNumberIds(wabaId, accessToken);
        if (!phoneNumberIds.includes(phoneNumberId)) {
          throw new BadRequestException('The number does not belong to that WhatsApp Business Account');
        }
        return await this.metaGraph.listTemplates(wabaId, accessToken);
      }

      const numbers = await this.ycloudPartner.listPhoneNumbers(wabaId);
      const phone = normalizePhone(config.phoneNumber);
      if (!numbers.some((number) => normalizePhone(number.phoneNumber) === phone)) {
        throw new BadRequestException('The number does not belong to that WhatsApp Business Account');
      }
      return await this.ycloudPartner.listTemplates(wabaId);
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      // El detalle del proveedor (p. ej. un error de permisos de Meta) va al log y, resumido, al
      // super admin: es quien tiene que corregir el token o el wabaId. Nunca lleva el token.
      this.logger.error(
        `No se pudieron leer las plantillas de la WABA ${wabaId} (${config.provider}): ${httpErrorDetail(error)}`,
      );
      throw new BadGatewayException(`${config.provider} rejected the request: ${providerMessage(error)}`);
    }
  }
}

/** El mensaje que dio el proveedor, sin el resto de la respuesta. */
function providerMessage(error: unknown): string {
  if (isAxiosError(error)) {
    const data = error.response?.data as
      | { error?: { message?: string }; message?: string }
      | undefined;
    return data?.error?.message ?? data?.message ?? `HTTP ${error.response?.status ?? 'error'}`;
  }
  return 'unexpected error';
}
