import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, WhatsAppTemplate } from '@tesseract/database';
import {
  WhatsAppTemplateDraft,
  buildTemplateDraftComponents,
  validateTemplateDraft,
} from '@tesseract/types';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger } from 'winston';
import { PrismaService } from '@/platform/database/prisma.service';
import { describeError } from '@/platform/common/utils/error-message';
import { maskPhone } from '@/platform/common/utils/mask-phone';
import { WhatsappConfigService } from '../whatsapp-config.service';
import { WabaTemplatesGateway } from './waba-templates.gateway';

/**
 * Crea plantillas en la WABA de un número desde el super admin, siempre posicionales, y las guarda
 * aquí en cuanto el proveedor las acepta. Quedan `PENDING` y activas: el envío rechaza las no
 * aprobadas, así que se pueden usar en cuanto Meta las aprueba, sin otro paso.
 */
@Injectable()
export class WhatsappTemplateAuthoringService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly whatsappConfigService: WhatsappConfigService,
    private readonly waba: WabaTemplatesGateway,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
  ) {}

  async create(configId: string, draft: WhatsAppTemplateDraft): Promise<WhatsAppTemplate> {
    // Las mismas reglas que el panel: si alguien llama la API sin pasar por él, no se le manda a
    // Meta algo que va a rechazar.
    const { errors } = validateTemplateDraft(draft);
    if (errors.length > 0) {
      throw new BadRequestException(
        `Invalid template: ${errors.map((error) => `${error.field} (${error.code})`).join(', ')}`,
      );
    }

    const config = await this.whatsappConfigService.getWhatsappConfigById(configId);
    if (!config) throw new NotFoundException('WhatsApp config not found');

    const name = draft.name.trim();
    const language = draft.language.trim();
    const existing = await this.prisma.whatsAppTemplate.findFirst({
      where: { whatsAppConfigId: configId, name, language },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException('This number already has a template with that name and language');
    }

    const access = await this.waba.access(config);
    const components = buildTemplateDraftComponents(draft);
    const created = await this.waba.createTemplate(access, {
      name,
      language,
      category: draft.category,
      components,
    });

    const now = new Date();
    try {
      return await this.prisma.whatsAppTemplate.create({
        data: {
          whatsAppConfigId: configId,
          name,
          language,
          displayName: draft.displayName?.trim() || null,
          body: draft.body.trim(),
          variables: { body: draft.variables.map((variable) => variable.name.trim()) },
          components: components as Prisma.InputJsonValue,
          externalId: created.externalId,
          status: created.status,
          category: created.category ?? draft.category,
          parameterFormat: 'POSITIONAL',
          unsupportedReason: null,
          isActive: true,
          syncedAt: now,
          submittedAt: now,
          statusUpdatedAt: now,
        },
      });
    } catch (error) {
      // Ya existe en la WABA: no se puede deshacer desde aquí. Queda en el log con lo necesario
      // para encontrarla, y la siguiente importación la trae.
      this.logger.error(
        `Plantilla ${name} (${language}) creada en la WABA ${access.wabaId} ` +
          `(id ${created.externalId ?? 'sin id'}) para ${maskPhone(config.phoneNumber)}, ` +
          `pero no se pudo guardar: ${describeError(error)}`,
      );
      throw new InternalServerErrorException(
        'The template was created in the WhatsApp Business Account but could not be saved here. Use Import to bring it.',
      );
    }
  }
}
