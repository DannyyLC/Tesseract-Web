import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@tesseract/database';
import {
  WhatsAppTemplateImportSummary,
  WhatsAppTemplateStatusRefresh,
} from '@tesseract/types';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger } from 'winston';
import { PrismaService } from '@/platform/database/prisma.service';
import { maskPhone } from '@/platform/common/utils/mask-phone';
import { WhatsappConfigService } from '../whatsapp-config.service';
import { RemoteTemplate, normalizeRemoteTemplate } from './remote-template';
import { planTemplateImport } from './template-import-plan';
import { WabaTemplatesGateway } from './waba-templates.gateway';

const keyOf = (template: { name: string; language: string }) =>
  `${template.name}\u0000${template.language}`;

/**
 * Sincroniza las plantillas de un número con su WABA. Lo usa el super admin: el equipo administra
 * las plantillas de todos los clientes, así que no depende de que el cliente las capture.
 *
 * - `importTemplates`: trae todo (crea, actualiza y desactiva lo que ya no está).
 * - `refreshStatuses`: solo actualiza el estado de lo que ya existe. Es el botón que se aprieta
 *   seguido mientras Meta revisa, así que no crea ni desactiva nada.
 */
@Injectable()
export class WhatsappTemplateImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly whatsappConfigService: WhatsappConfigService,
    private readonly waba: WabaTemplatesGateway,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
  ) {}

  async importTemplates(configId: string): Promise<WhatsAppTemplateImportSummary> {
    const { config, remotes } = await this.fetchRemotes(configId);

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
        status: true,
        submittedAt: true,
      },
    });

    const plan = planTemplateImport(locals, remotes, new Date());
    const json = (value: unknown) => value as Prisma.InputJsonValue;

    await this.prisma.$transaction([
      ...plan.creates.map(({ components, ...data }) =>
        this.prisma.whatsAppTemplate.create({
          data: { ...data, components: json(components), whatsAppConfigId: configId },
        }),
      ),
      ...plan.updates.map(({ id, data: { components, ...data } }) =>
        this.prisma.whatsAppTemplate.update({
          where: { id },
          data: { ...data, components: json(components) },
        }),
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

  /**
   * Estado, categoría y motivo de rechazo de las plantillas que ya están guardadas, tal como están en
   * la WABA ahora. `statusUpdatedAt` solo se mueve si el estado cambió.
   */
  async refreshStatuses(configId: string): Promise<WhatsAppTemplateStatusRefresh> {
    const { remotes } = await this.fetchRemotes(configId);
    const remotesByKey = new Map(remotes.map((remote) => [keyOf(remote), remote]));
    const now = new Date();

    const locals = await this.prisma.whatsAppTemplate.findMany({
      where: { whatsAppConfigId: configId },
      select: { id: true, name: true, language: true, status: true, isActive: true },
    });

    const result: WhatsAppTemplateStatusRefresh = {
      checked: 0,
      changed: [],
      missing: [],
      checkedAt: now,
    };
    const updates: Prisma.PrismaPromise<unknown>[] = [];

    for (const local of locals) {
      const remote = remotesByKey.get(keyOf(local));
      if (!remote) {
        // Una desactivada ya se sabe que no está; avisar de ella sería ruido.
        if (local.isActive) result.missing.push({ name: local.name, language: local.language });
        continue;
      }
      result.checked++;
      const changed = local.status !== remote.status;
      if (changed) {
        result.changed.push({
          name: local.name,
          language: local.language,
          from: local.status,
          to: remote.status,
        });
      }
      updates.push(
        this.prisma.whatsAppTemplate.update({
          where: { id: local.id },
          data: {
            status: remote.status,
            category: remote.category,
            rejectionReason: remote.rejectionReason,
            syncedAt: now,
            ...(changed && { statusUpdatedAt: now }),
          },
        }),
      );
    }

    await this.prisma.$transaction(updates);
    return result;
  }

  private async fetchRemotes(configId: string) {
    const config = await this.whatsappConfigService.getWhatsappConfigById(configId);
    if (!config) throw new NotFoundException('WhatsApp config not found');

    const access = await this.waba.access(config);
    const raw = await this.waba.listTemplates(access);
    const remotes = raw
      .map(normalizeRemoteTemplate)
      .filter((template): template is RemoteTemplate => template !== null);
    return { config, remotes };
  }
}
