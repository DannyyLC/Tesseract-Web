import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, WhatsAppConfig, WhatsAppTemplate } from '@tesseract/database';
import {
  TemplateComponentPayload,
  WhatsAppTemplateDraft,
  buildTemplateDraftComponents,
  templateEditBlockReason,
  validateTemplateDraft,
} from '@tesseract/types';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger } from 'winston';
import { PrismaService } from '@/platform/database/prisma.service';
import { describeError } from '@/platform/common/utils/error-message';
import { maskPhone } from '@/platform/common/utils/mask-phone';
import { WhatsappConfigService } from '../whatsapp-config.service';
import { WabaTemplatesGateway } from './waba-templates.gateway';
import {
  HEADER_IMAGE_SAMPLE_TTL_SECONDS,
  TemplateHeaderImageService,
} from './template-header-image.service';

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
    private readonly headerImages: TemplateHeaderImageService,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
  ) {}

  async create(configId: string, draft: WhatsAppTemplateDraft): Promise<WhatsAppTemplate> {
    // Las mismas reglas que el panel: si alguien llama la API sin pasar por él, no se le manda a
    // Meta algo que va a rechazar.
    assertValidDraft(draft);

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

    const headerImageUrl = await this.sampleHeaderImageUrl(config, draft);
    const access = await this.waba.access(config);
    const components = buildTemplateDraftComponents(draft, headerImageUrl);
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
          components: storedComponents(components),
          ...headerFields(draft),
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

  /**
   * Edita la plantilla en la WABA: reemplaza sus componentes y la manda de nuevo a revisión. El
   * nombre, el idioma y la categoría no cambian (la categoría no la deja cambiar YCloud, ni Meta en
   * una aprobada). Solo `APPROVED`, `REJECTED` o `PAUSED`; una aprobada, una vez al día como mucho
   * (lo aplica Meta y su rechazo llega tal cual).
   */
  async edit(templateId: string, draft: WhatsAppTemplateDraft): Promise<WhatsAppTemplate> {
    const template = await this.prisma.whatsAppTemplate.findUnique({ where: { id: templateId } });
    if (!template) throw new NotFoundException('Template not found');

    const config = await this.whatsappConfigService.getWhatsappConfigById(template.whatsAppConfigId);
    if (!config) throw new NotFoundException('WhatsApp config not found');

    const block = templateEditBlockReason(template, config.provider);
    if (block) {
      throw new BadRequestException(`This template cannot be edited in the provider (${block})`);
    }
    if (draft.name.trim() !== template.name || draft.language.trim() !== template.language) {
      throw new BadRequestException('The name and language of a template cannot be changed');
    }
    // La categoría no viaja en la edición; se valida con la guardada para no rechazar por ella.
    const edited = { ...draft, category: template.category ?? draft.category } as WhatsAppTemplateDraft;
    assertValidDraft(edited);

    const headerImageUrl = await this.sampleHeaderImageUrl(config, edited);
    const access = await this.waba.access(config);
    const components = buildTemplateDraftComponents(edited, headerImageUrl);
    const { status } = await this.waba.editTemplate(access, template, components);

    const now = new Date();
    try {
      return await this.prisma.whatsAppTemplate.update({
        where: { id: template.id },
        data: {
          displayName: draft.displayName?.trim() || null,
          body: edited.body.trim(),
          variables: { body: edited.variables.map((variable) => variable.name.trim()) },
          components: storedComponents(components),
          ...headerFields(edited),
          status,
          rejectionReason: null,
          parameterFormat: 'POSITIONAL',
          syncedAt: now,
          submittedAt: now,
          ...(status !== template.status && { statusUpdatedAt: now }),
        },
      });
    } catch (error) {
      this.logger.error(
        `Plantilla ${template.name} (${template.language}) editada en la WABA ${access.wabaId} ` +
          `para ${maskPhone(config.phoneNumber)}, pero no se pudo guardar: ${describeError(error)}`,
      );
      throw new InternalServerErrorException(
        'The template was edited in the WhatsApp Business Account but could not be saved here. Use Import to refresh it.',
      );
    }
  }

  /**
   * Asigna la imagen que se envía por defecto en una plantilla con header `IMAGE`. No toca la WABA
   * ni la manda a revisión: Meta aprueba el formato, no una imagen fija, así que cada envío puede
   * llevar otra. Es lo que hace enviable una `IMAGE` importada, que llega sin imagen.
   */
  async setHeaderImage(templateId: string, imageId: string): Promise<WhatsAppTemplate> {
    const template = await this.prisma.whatsAppTemplate.findUnique({ where: { id: templateId } });
    if (!template) throw new NotFoundException('Template not found');
    if (template.headerFormat !== 'IMAGE') {
      throw new BadRequestException('This template has no image header');
    }
    await this.headerImages.assertExists(template.whatsAppConfigId, imageId);
    return this.prisma.whatsAppTemplate.update({
      where: { id: template.id },
      data: { headerImageId: imageId },
    });
  }

  /**
   * El enlace del ejemplo de un header `IMAGE`, o `undefined` si el header no es imagen. Solo YCloud
   * acepta el ejemplo como enlace (`example.header_url`); Meta directo exige subirlo antes con su
   * Resumable Upload API, que aquí no se usa.
   */
  private async sampleHeaderImageUrl(
    config: WhatsAppConfig,
    draft: WhatsAppTemplateDraft,
  ): Promise<string | undefined> {
    if (draft.headerFormat !== 'IMAGE') return undefined;
    if (config.provider !== 'ycloud') {
      throw new BadRequestException('Image headers can only be created on YCloud numbers');
    }
    const imageId = (draft.headerImageId as string).trim();
    await this.headerImages.assertExists(config.id, imageId);
    return this.headerImages.signedUrl(config.id, imageId, HEADER_IMAGE_SAMPLE_TTL_SECONDS);
  }
}

/** Las columnas del header que se guardan junto con la plantilla. */
function headerFields(draft: WhatsAppTemplateDraft): { headerFormat: string | null; headerImageId: string | null } {
  if (draft.headerFormat === 'IMAGE') {
    return { headerFormat: 'IMAGE', headerImageId: (draft.headerImageId as string).trim() };
  }
  return { headerFormat: draft.header?.trim() ? 'TEXT' : null, headerImageId: null };
}

/**
 * Los componentes que se guardan: los mismos que se mandaron, sin el enlace firmado del ejemplo.
 * Caduca en minutos y no sirve para nada después; la imagen queda en `headerImageId`.
 */
function storedComponents(components: TemplateComponentPayload[]): Prisma.InputJsonValue {
  return components.map((component) =>
    component.type === 'HEADER' && component.format === 'IMAGE'
      ? { type: 'HEADER', format: 'IMAGE' }
      : component,
  ) as Prisma.InputJsonValue;
}

function assertValidDraft(draft: WhatsAppTemplateDraft): void {
  const { errors } = validateTemplateDraft(draft);
  if (errors.length > 0) {
    throw new BadRequestException(
      `Invalid template: ${errors.map((error) => `${error.field} (${error.code})`).join(', ')}`,
    );
  }
}
