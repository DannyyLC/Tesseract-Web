import { Body, Controller, NotFoundException, Post, Req, UseGuards } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { DatasetImagesService } from '@/automation/datasets/core/dataset-images.service';
import { PrismaService } from '@/platform/database/prisma.service';
import { TemplateHeaderImageDto } from '../../dto/template-header-image.dto';
import {
  HEADER_IMAGE_SEND_TTL_SECONDS,
  TemplateHeaderImageService,
} from '../../templates/template-header-image.service';
import {
  TemplateImageAccessGuard,
  TemplateImageRequest,
  templateImageClaimsOf,
} from '../../templates/template-image-token.service';
import { SENDABLE_TEMPLATE_WHERE } from '../../templates/template-sendability';

/**
 * La imagen con la que la tool `send_bulk_whatsapp` (apps/agents/src/tools/whatsapp_outbound.py)
 * manda una plantilla que lleva imagen en el header.
 *
 * Se pide en el momento de enviar, no al armar la ejecución: así solo se firman las imágenes que se
 * usan y el enlace nunca pasa por el modelo, que solo indica fila y columna. Los mensajes de error
 * van dirigidos a él: le dicen qué corregir.
 *
 * Sin el límite por IP por lo mismo que `DatasetQueryController`: todas las llamadas salen del
 * servicio de agentes. Lo que protege este endpoint es el token con alcance.
 */
@SkipThrottle()
@Controller('internal/whatsapp-templates')
@UseGuards(TemplateImageAccessGuard)
export class TemplateHeaderImageController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly datasetImages: DatasetImagesService,
    private readonly templateHeaderImages: TemplateHeaderImageService,
  ) {}

  @Post('header-image')
  async headerImage(
    @Req() request: TemplateImageRequest,
    @Body() body: TemplateHeaderImageDto,
  ): Promise<{ link: string }> {
    const { organizationId, workflowId, whatsAppConfigId } = templateImageClaimsOf(request);

    const template = await this.prisma.whatsAppTemplate.findFirst({
      where: {
        ...SENDABLE_TEMPLATE_WHERE,
        id: body.templateId,
        whatsAppConfigId,
        isActive: true,
        headerFormat: 'IMAGE',
      },
      select: { headerImageId: true },
    });

    if (!template?.headerImageId) {
      throw new NotFoundException('Esa plantilla no está disponible o no lleva imagen');
    }

    if (body.image) {
      const image = await this.datasetImages.resolveReference(
        organizationId,
        workflowId,
        body.image,
      );
      return {
        link: await this.datasetImages.signedUrl(
          image,
          organizationId,
          HEADER_IMAGE_SEND_TTL_SECONDS,
        ),
      };
    }

    return {
      link: await this.templateHeaderImages.signedUrl(
        whatsAppConfigId,
        template.headerImageId,
        HEADER_IMAGE_SEND_TTL_SECONDS,
      ),
    };
  }
}
