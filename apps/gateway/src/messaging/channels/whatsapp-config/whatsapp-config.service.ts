import { InteractiveMessage } from '@/messaging/interactive-options/interactive-options';
import { SecretFieldsCipher } from '@/automation/tools/core/secret-fields-cipher.service';
import { ConversationsService } from '@/messaging/conversations/conversations.service';
import {
  PostTurnAction,
  PostTurnActionHandler,
  runPostTurnActions,
} from '@/messaging/post-turn-actions';
import { GoogleDriveService } from '@/platform/cloud/google-drive/google-drive.service';
import { maskPhone } from '@/platform/common/utils/mask-phone';
import { normalizePhone, phoneNumberVariants } from '@/platform/common/utils/normalize-phone';
import { PrismaService } from '@/platform/database/prisma.service';
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { JsonObject } from '@prisma/client/runtime/client';
import {
  ChatRole,
  WhatsAppConfig,
  WhatsAppConnectionStatus,
  WhatsAppTemplate,
} from '@tesseract/database';
import {
  WhatsAppTemplateStatusCounts,
  getPlanLimits,
  validateTemplateVariableNames,
} from '@tesseract/types';
import * as crypto from 'crypto';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger } from 'winston';
import { IWBPayloadConsumer } from './payload-consumers/wb-payload-consumer.interface';
import {
  IWBTransporter,
  WBFile,
  WBSender,
  WBTemplateVariables, WhatsAppProvider
} from './transporters/wb-transporter.interface';
import { WBTransporterResolver } from './transporters/wb-transporter.resolver';
import {
  MetaSessionData,
  WHATSAPP_SESSION_SECRET_FIELDS,
  whatsappSessionContext,
} from './whatsapp-session-data';
import {
  SendableTemplate,
  TemplateNotSendableError,
  hasImageHeader,
  templateBodyVariableNames,
  templateNotSendableReason,
} from './templates/template-sendability';
import {
  HEADER_IMAGE_SEND_TTL_SECONDS,
  TemplateHeaderImageService,
} from './templates/template-header-image.service';
import { toText } from '@/platform/common/utils/to-text';
import { countTemplateStatuses } from './templates/template-status-counts';

/** Ventana de tolerancia para el timestamp de la firma de webhooks (5 minutos). */
const WEBHOOK_SIGNATURE_TOLERANCE_SECONDS = 300;

/** Rechaza unos nombres que descuadrarían los envíos. Las reglas son las mismas que usa el panel. */
function assertVariableNames(template: {
  body?: string | null;
  variables?: WhatsAppTemplate['variables'] | object;
  parameterFormat?: string | null;
}): void {
  const issues = validateTemplateVariableNames({
    body: template.body,
    names: templateBodyVariableNames({ variables: template.variables ?? {} }),
    parameterFormat: template.parameterFormat,
  });
  if (issues.length === 0) return;
  throw new BadRequestException(
    `Invalid template variables: ${issues
      .map(({ index, code }) => (index === null ? code : `variables.${index}: ${code}`))
      .join(', ')}`,
  );
}

@Injectable()
export class WhatsappConfigService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly transporterResolver: WBTransporterResolver,
    private readonly driveService: GoogleDriveService,
    private readonly conversationsService: ConversationsService,
    private readonly secretFieldsCipher: SecretFieldsCipher,
    private readonly templateHeaderImages: TemplateHeaderImageService,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
  ) {}

  /** Solo números vivos: uno borrado se contesta igual que uno inexistente. */
  async getWhatsappConfigById(id: string) {
    try {
      const account = await this.prismaService.whatsAppConfig.findFirst({
        where: { id, deletedAt: null },
      });
      return account;
    } catch (error) {
      this.logger.error('Error fetching WhatsApp config by ID:', error);
      return null;
    }
  }

  /**
   * Resuelve la config por el número del negocio, tolerando que el formato guardado no sea el
   * mismo que manda YCloud.
   *
   * Primero la igualdad exacta: es el camino de siempre y entra por el índice único de la columna.
   * Si no hay match se reintenta con las formas equivalentes del mismo número
   * ({@link phoneNumberVariants}), porque un desajuste de formato aquí no devuelve un error: hace
   * que el webhook responda 200 y el mensaje del cliente se pierda sin rastro.
   *
   * El `warn` del segundo camino no es decorativo: dice qué fila quedó con un formato distinto al
   * que manda el proveedor, que es lo que hace falta para limpiarla a mano.
   *
   * Solo números vivos: uno borrado no recibe ni envía. Es la puerta de todo el tráfico (webhooks
   * entrantes y `resolveTransporter`), así que este filtro es el que apaga un número borrado.
   */
  async getWhatsappConfigByPhoneNumber(phoneNumber: string) {
    try {
      const account = await this.prismaService.whatsAppConfig.findFirst({
        where: { phoneNumber, deletedAt: null },
      });
      if (account) return account;

      const variants = phoneNumberVariants(phoneNumber);
      if (variants.length === 0) return null;

      const byVariant = await this.prismaService.whatsAppConfig.findFirst({
        where: { phoneNumber: { in: variants }, deletedAt: null },
      });

      if (byVariant) {
        this.logger.warn('WhatsApp config resuelta por variante del número, no por match exacto', {
          recibido: maskPhone(phoneNumber),
          guardado: maskPhone(byVariant.phoneNumber),
          configId: byVariant.id,
        });
      }

      return byVariant;
    } catch (error) {
      this.logger.error('Error fetching WhatsApp config by phone number:', error);
      return null;
    }
  }

  /**
   * Crea un número nuevo. Antes de llamarlo, quien da de alta debe buscar una fila borrada de la
   * misma organización (`findDeletedInOrganization`) y restaurarla en su lugar.
   *
   * @param approved `true` cuando la propiedad del número ya está probada: lo da de alta un super
   * admin o lo vinculó su dueño por Embedded Signup. Sin aprobar (`approvedAt` NULL) no recibe ni
   * envía nada (ver el comentario de `approvedAt` en schema.prisma).
   */
  async createRecordAndgenerateWebhookSecret(
    organizationId: string,
    workflowId: string,
    phoneNumber: string,
    presentation?: { displayName?: string; description?: string },
    // Sin esto el número nace en YCloud, como siempre. `sessionData` solo lo usa Meta.
    channel?: { provider: WhatsAppProvider; sessionData?: JsonObject },
    approved = false,
  ): Promise<WhatsAppConfig | null> {
    try {
      // El id se genera aquí (y no con el `@default(uuid())` de la base) porque el cifrado de
      // `sessionData` queda atado a él: hace falta antes del INSERT.
      const id = crypto.randomUUID();
      const newRecord = await this.prismaService.whatsAppConfig.create({
        data: {
          id,
          provider: channel?.provider ?? 'ycloud',
          ...(channel?.sessionData && {
            sessionData: await this.secretFieldsCipher.encryptFields(
              channel.sessionData,
              WHATSAPP_SESSION_SECRET_FIELDS,
              whatsappSessionContext(id),
            ),
          }),
          organizationId: organizationId,
          // Canónico, nunca una variante: este valor es el remitente que sale hacia YCloud.
          phoneNumber: normalizePhone(phoneNumber) ?? phoneNumber,
          webhookUrl: `${process.env.DOMAIN_BASE_URL}/whatsapp-config/whatsapp-webhook`,
          defaultWorkflowId: workflowId,
          isActive: true,
          approvedAt: approved ? new Date() : null,
          displayName: presentation?.displayName?.trim() || undefined,
          description: presentation?.description?.trim() || undefined,
        },
      });

      return newRecord;
    } catch (error) {
      this.logger.error('Error creating WhatsApp config:', error);
      return null;
    }
  }

  /**
   * Todos los números de la organización, sin importar a qué workflow ruteen (o si
   * todavía no ruteen a ninguno) — la página de Canales, a diferencia de la vista
   * anidada en un workflow que solo pide los suyos.
   */
  async getConfigsByOrganization(organizationId: string): Promise<WhatsAppConfig[]> {
    try {
      return await this.prismaService.whatsAppConfig.findMany({
        where: { organizationId, deletedAt: null },
        orderBy: { createdAt: 'desc' },
      });
    } catch (error) {
      this.logger.error('Error fetching WhatsApp configs by organization:', error);
      return [];
    }
  }

  /**
   * Plantillas activas de cada número por estado, para la lista del super admin. Las desactivadas
   * (ya no están en la WABA, o apagadas a mano) no cuentan.
   */
  async getTemplateStatusCounts(configIds: string[]): Promise<Map<string, WhatsAppTemplateStatusCounts>> {
    if (configIds.length === 0) return new Map();
    const rows = await this.prismaService.whatsAppTemplate.groupBy({
      by: ['whatsAppConfigId', 'status'],
      where: { whatsAppConfigId: { in: configIds }, isActive: true },
      _count: { _all: true },
    });
    return countTemplateStatuses(configIds, rows);
  }

  /**
   * ¿Ya hay OTRA config con este número (o una variante equivalente, ver `phoneNumberVariants`)?
   * `excludeConfigId` deja fuera la propia fila: editar sin tocar el teléfono no es un duplicado.
   * A diferencia de `getWhatsappConfigByPhoneNumber`, no traga errores: si la base falla, la
   * edición no debe seguir como si el número estuviera libre.
   */
  async isPhoneNumberTaken(phoneNumber: string, excludeConfigId: string): Promise<boolean> {
    const variants = phoneNumberVariants(phoneNumber);
    if (variants.length === 0) return false;
    const other = await this.prismaService.whatsAppConfig.findFirst({
      where: { phoneNumber: { in: variants }, id: { not: excludeConfigId }, deletedAt: null },
      select: { id: true },
    });
    return other !== null;
  }

  async updatePhoneNumber(configId: string, phoneNumber: string): Promise<void> {
    try {
      await this.prismaService.whatsAppConfig.update({
        where: { id: configId },
        data: { phoneNumber: normalizePhone(phoneNumber) ?? phoneNumber },
      });
    } catch (error) {
      this.logger.error('Error updating WhatsApp phone number:', error);
    }
  }

  /**
   * Soft delete: el número deja de recibir y enviar, y desaparece de las listas, pero conserva sus
   * plantillas y el historial de sus conversaciones por si la misma organización lo vuelve a dar
   * de alta (`restoreRecord`).
   *
   * Se le quita la marca de remitente por defecto (el índice único parcial de esa marca no mira
   * `deletedAt`) y se sueltan los cron triggers que lo usaban como remitente, igual que hacía el
   * `SetNull` del borrado físico: vuelven a usar el número del workflow.
   */
  async deleteRecord(configId: string): Promise<boolean> {
    try {
      await this.prismaService.$transaction([
        this.prismaService.whatsAppConfig.update({
          where: { id: configId },
          data: { deletedAt: new Date(), isDefaultForOutbound: false },
        }),
        this.prismaService.workflowCronTrigger.updateMany({
          where: { whatsAppConfigId: configId },
          data: { whatsAppConfigId: null },
        }),
      ]);
      return true;
    } catch (error) {
      this.logger.error('Error deleting WhatsApp config record:', error);
      return false;
    }
  }

  /**
   * La fila borrada más reciente de esta organización con ese número (o una variante equivalente).
   * Es la que se restaura cuando la misma organización vuelve a dar de alta el número; una fila
   * borrada de otra organización nunca se restaura: ese alta crea una fila nueva.
   */
  async findDeletedInOrganization(
    organizationId: string,
    phoneNumber: string,
  ): Promise<WhatsAppConfig | null> {
    const variants = phoneNumberVariants(phoneNumber);
    return this.prismaService.whatsAppConfig.findFirst({
      where: {
        organizationId,
        phoneNumber: { in: variants.length > 0 ? variants : [phoneNumber] },
        deletedAt: { not: null },
      },
      orderBy: { deletedAt: 'desc' },
    });
  }

  /**
   * Restaura un número borrado de la misma organización: vuelve con sus plantillas y su historial,
   * ligado al workflow nuevo. Solo procede si ningún número vivo usa ya ese teléfono; si otro lo
   * tiene, el índice único parcial rechaza el UPDATE y esto lanza.
   *
   * @param approved Igual que en `createRecordAndgenerateWebhookSecret`. No pisa una aprobación previa.
   */
  async restoreRecord(
    configId: string,
    params: {
      workflowId: string;
      approved?: boolean;
      /** Solo si cambia de proveedor; las credenciales de Meta se escriben aparte (`updateConfig`). */
      provider?: WhatsAppProvider;
      presentation?: { displayName?: string; description?: string };
    },
  ): Promise<WhatsAppConfig> {
    const restored = await this.prismaService.whatsAppConfig.update({
      where: { id: configId },
      data: {
        deletedAt: null,
        isActive: true,
        defaultWorkflowId: params.workflowId,
        ...(params.provider && { provider: params.provider }),
        ...(params.presentation?.displayName?.trim() && {
          displayName: params.presentation.displayName.trim(),
        }),
        ...(params.presentation?.description?.trim() && {
          description: params.presentation.description.trim(),
        }),
      },
    });
    if (params.approved && !restored.approvedAt) {
      return this.prismaService.whatsAppConfig.update({
        where: { id: configId },
        data: { approvedAt: new Date() },
      });
    }
    return restored;
  }

  /**
   * Cuántos números vivos tiene la organización y cuántos le permite su plan
   * (`customMaxWhatsappNumbers` o el valor del plan; -1 = sin tope). Se consulta solo al dar de
   * alta: bajar de plan no desconecta los que ya tiene.
   *
   * `disconnected`: de los vivos, cuántos perdieron su vinculación con Meta (`PARTNER_REMOVED`).
   * Reconectarlos no ocupa lugar, así que con el tope lleno todavía se puede abrir el flujo de alta.
   */
  async getNumberQuota(
    organizationId: string,
  ): Promise<{ used: number; limit: number; disconnected: number }> {
    const live = { organizationId, deletedAt: null };
    const [organization, used, disconnected] = await Promise.all([
      this.prismaService.organization.findUnique({
        where: { id: organizationId },
        select: { plan: true, customMaxWhatsappNumbers: true },
      }),
      this.prismaService.whatsAppConfig.count({ where: live }),
      this.prismaService.whatsAppConfig.count({
        where: { ...live, wabaId: { not: null }, connectionStatus: 'DISCONNECTED' },
      }),
    ]);
    if (!organization) throw new NotFoundException('Organización no encontrada');
    const limit =
      organization.customMaxWhatsappNumbers ??
      getPlanLimits(organization.plan).maxWhatsappNumbers;
    return { used, limit, disconnected };
  }

  async getConfigsByOrganizationAndWorkflow(
    organizationId: string,
    workflowId: string,
  ): Promise<WhatsAppConfig[]> {
    try {
      const records = await this.prismaService.whatsAppConfig.findMany({
        where: {
          organizationId: organizationId,
          defaultWorkflowId: workflowId,
          deletedAt: null,
        },
        orderBy: { createdAt: 'desc' },
      });
      return records;
    } catch (error) {
      this.logger.error('Error fetching WhatsApp configs by organization and workflow:', error);
      return [];
    }
  }

  /**
   * Edita un número desde la pantalla de configuración del canal.
   *
   * Solo se escribe lo que llegó; un campo ausente se queda como estaba. `displayName`/
   * `description` son texto de presentación, así que vaciarlos es un estado legítimo y
   * se guarda como NULL. `phoneNumber` no se toca acá: es la llave con la que el
   * webhook resuelve la fila (para eso está `updatePhoneNumber`).
   *
   * `workflowId` es tri-estado: ausente no se toca, `null` desasigna, string reasigna
   * — el caller (controller) ya validó que ese workflow existe y es de la misma
   * organización antes de llegar hasta acá.
   */
  async updateConfig(
    configId: string,
    fields: {
      displayName?: string;
      description?: string;
      workflowId?: string | null;
      isDefaultForOutbound?: boolean;
      phoneNumber?: string;
      /** `null` lo borra. Lo fija el super admin para poder importar plantillas. */
      wabaId?: string | null;
      /** Parcial: se mezcla con lo ya guardado. Ver `mergeSessionData`. */
      sessionData?: Partial<MetaSessionData>;
    },
  ): Promise<boolean> {
    try {
      const data: {
        phoneNumber?: string;
        wabaId?: string | null;
        sessionData?: JsonObject;
        displayName?: string | null;
        description?: string | null;
        defaultWorkflowId?: string | null;
        isDefaultForOutbound?: boolean;
      } = {};

      if (fields.phoneNumber !== undefined) {
        // Canónico, nunca una variante: es el remitente que sale hacia el proveedor.
        data.phoneNumber = normalizePhone(fields.phoneNumber) ?? fields.phoneNumber;
      }

      if (fields.wabaId !== undefined) {
        data.wabaId = fields.wabaId?.trim() || null;
      }

      if (fields.sessionData && Object.keys(fields.sessionData).length > 0) {
        data.sessionData = await this.mergeSessionData(configId, fields.sessionData);
      }

      if (fields.displayName !== undefined) {
        data.displayName = fields.displayName.trim() || null;
      }

      if (fields.description !== undefined) {
        data.description = fields.description.trim() || null;
      }

      if (fields.workflowId !== undefined) {
        data.defaultWorkflowId = fields.workflowId;
      }

      if (fields.isDefaultForOutbound !== undefined) {
        data.isDefaultForOutbound = fields.isDefaultForOutbound;
      }

      if (Object.keys(data).length === 0) return true;

      // Marcar este como default: el índice único parcial garantiza en la base que a lo más
      // uno puede tener `isDefaultForOutbound = true` por `defaultWorkflowId`, pero Postgres
      // rechazaría el UPDATE si el número que ya tenía la marca no se le quita primero — así
      // que se hace en una transacción, no porque haga falta atomicidad contra otra escritura.
      if (data.isDefaultForOutbound === true) {
        // Si el workflow no viaja en esta misma llamada, hay que leer el que ya tenía — pero
        // solo entonces: no vale la pena una consulta extra cuando el caller ya lo mandó.
        const workflowId =
          data.defaultWorkflowId !== undefined
            ? data.defaultWorkflowId
            : (
                await this.prismaService.whatsAppConfig.findUnique({
                  where: { id: configId },
                  select: { defaultWorkflowId: true },
                })
              )?.defaultWorkflowId;

        if (workflowId) {
          await this.prismaService.$transaction([
            this.prismaService.whatsAppConfig.updateMany({
              where: {
                defaultWorkflowId: workflowId,
                isDefaultForOutbound: true,
                id: { not: configId },
              },
              data: { isDefaultForOutbound: false },
            }),
            this.prismaService.whatsAppConfig.update({ where: { id: configId }, data }),
          ]);
          return true;
        }
      }

      await this.prismaService.whatsAppConfig.update({ where: { id: configId }, data });
      return true;
    } catch (error) {
      this.logger.error('Error updating WhatsApp config:', error);
      return false;
    }
  }

  /**
   * Mezcla `patch` sobre el `sessionData` guardado y devuelve el objeto completo listo para
   * escribir. Se cifra el resultado entero, no solo el parche: lo que ya estaba cifrado se
   * conserva tal cual (el cifrado lo salta) y un valor guardado en claro antes de existir esa capa
   * queda cifrado en cuanto se toca la config.
   *
   * Es leer-modificar-escribir sin bloqueo; aceptable para una edición manual del super admin.
   */
  private async mergeSessionData(
    configId: string,
    patch: Partial<MetaSessionData>,
  ): Promise<JsonObject> {
    const current = await this.prismaService.whatsAppConfig.findUnique({
      where: { id: configId },
      select: { sessionData: true },
    });
    const existing =
      current?.sessionData && typeof current.sessionData === 'object' && !Array.isArray(current.sessionData)
        ? (current.sessionData)
        : {};

    return (await this.secretFieldsCipher.encryptFields(
      { ...existing, ...patch },
      WHATSAPP_SESSION_SECRET_FIELDS,
      whatsappSessionContext(configId),
    ));
  }

  /** Marca el número como verificado por un super admin. Idempotente: no pisa la fecha original. */
  async approve(configId: string): Promise<boolean> {
    try {
      await this.prismaService.whatsAppConfig.updateMany({
        where: { id: configId, approvedAt: null },
        data: { approvedAt: new Date() },
      });
      return true;
    } catch (error) {
      this.logger.error('Error approving WhatsApp config:', error);
      return false;
    }
  }

  /**
   * Marca el número como vinculado a su WABA por Embedded Signup: conectado y aprobado. La
   * aprobación manual existía porque la plataforma no podía probar de quién era un número; aquí
   * lo prueba Meta (el dueño inició sesión y lo vinculó). No pisa una `approvedAt` previa.
   *
   * Lanza si la base falla: quien lo llama es un webhook que debe pedir reintento.
   */
  async markLinkedToWaba(configId: string, wabaId: string): Promise<void> {
    const now = new Date();
    await this.prismaService.whatsAppConfig.update({
      where: { id: configId },
      data: { wabaId, connectionStatus: 'CONNECTED', lastConnectedAt: now, connectionError: null },
    });
    await this.prismaService.whatsAppConfig.updateMany({
      where: { id: configId, approvedAt: null },
      data: { approvedAt: now },
    });
  }

  /**
   * La WABA dejó de estar vinculada al partner: sus números ya no reciben ni mandan nada por
   * nosotros. No se borran (conservan historial y templates) ni se toca `isActive`, que es del
   * cliente. Devuelve los números que cambiaron, para la bitácora. Lanza si la base falla.
   *
   * Solo números de YCloud: quien avisa es YCloud, y un número de la misma WABA conectado directo
   * a Meta (`provider = 'meta'`) no pasa por su cuenta de partner, así que no se desconecta.
   */
  async markWabaDisconnected(
    wabaId: string,
    reason: string,
  ): Promise<Pick<WhatsAppConfig, 'id' | 'organizationId' | 'phoneNumber'>[]> {
    const where = { wabaId, provider: 'ycloud' satisfies WhatsAppProvider, deletedAt: null };
    const configs = await this.prismaService.whatsAppConfig.findMany({
      where,
      select: { id: true, organizationId: true, phoneNumber: true },
    });
    if (configs.length === 0) return [];
    await this.prismaService.whatsAppConfig.updateMany({
      where: { ...where, id: { in: configs.map((config) => config.id) } },
      data: { connectionStatus: 'DISCONNECTED', connectionError: reason },
    });
    return configs;
  }

  async updateIsActive(configId: string, isActive: boolean): Promise<boolean> {
    try {
      await this.prismaService.whatsAppConfig.update({
        where: { id: configId },
        data: { isActive: isActive },
      });
      return true;
    } catch (error) {
      this.logger.error('Error updating WhatsApp config isActive status:', error);
      return false;
    }
  }

  async updateConnectionStatus(
    configId: string,
    connectionStatus: WhatsAppConnectionStatus,
  ): Promise<boolean> {
    try {
      await this.prismaService.whatsAppConfig.update({
        where: { id: configId },
        data: { connectionStatus: connectionStatus },
      });
      return true;
    } catch (error) {
      this.logger.error('Error updating WhatsApp config connection status:', error);
      return false;
    }
  }

  /**
   * Verifica la firma HMAC de un webhook de YCloud.
   *
   * El header viene con formato `t=<unix>,v1=<hmac_hex>` y se firma
   * `<timestamp>.<payload>` con `Y_CLOUD_WEBHOOK_SECRET`.
   *
   * @param payload Cuerpo crudo de la petición. Debe ser el raw body, no un
   *   `JSON.stringify` del body parseado: re-serializar puede alterar orden de
   *   llaves o escapes de Unicode y romper la firma.
   * @param signatureHeader Contenido del header `ycloud-signature`.
   */
  verifySignature(payload: string, signatureHeader: string): boolean {
    const secret = process.env.Y_CLOUD_WEBHOOK_SECRET ?? '';
    if (!secret || !signatureHeader) return false;

    // Parseo tolerante: el header puede venir vacío, con partes faltantes o en
    // otro orden. Antes, un header malformado lanzaba TypeError.
    //
    // Se aceptan `v1` y `s` como llave de la firma: el código anterior tomaba
    // ciegamente `parts[1]` sin mirar el nombre, así que no hay certeza de cuál
    // manda YCloud realmente. Aceptar ambas evita romper producción.
    let timestamp: string | undefined;
    let signature: string | undefined;

    for (const part of signatureHeader.split(',')) {
      const separator = part.indexOf('=');
      if (separator === -1) continue;
      const key = part.slice(0, separator).trim();
      const value = part.slice(separator + 1).trim();
      if (key === 't') timestamp = value;
      else if (key === 'v1' || key === 's') signature = value;
    }

    if (!timestamp || !signature) return false;

    // Frescura: cierra la ventana de replay con una firma legítima capturada.
    // La unidad del timestamp se detecta sola porque tampoco está confirmada:
    // en segundos ronda 1.7e9, en milisegundos 1.7e12.
    const rawTimestamp = Number(timestamp);
    if (!Number.isFinite(rawTimestamp)) return false;

    const timestampSeconds = rawTimestamp > 1e12 ? rawTimestamp / 1000 : rawTimestamp;
    const ageSeconds = Math.abs(Date.now() / 1000 - timestampSeconds);
    if (ageSeconds > WEBHOOK_SIGNATURE_TOLERANCE_SECONDS) {
      this.logger.warn(
        `Firma de YCloud fuera de la ventana de tolerancia (${Math.round(ageSeconds)}s)`,
      );
      return false;
    }

    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(`${timestamp}.${payload}`)
      .digest('hex');

    // Comparación en tiempo constante. timingSafeEqual exige buffers de igual
    // longitud, así que se descarta antes cualquier firma de largo distinto.
    const received = Buffer.from(signature, 'utf8');
    const expected = Buffer.from(expectedSignature, 'utf8');
    if (received.length !== expected.length) return false;

    return crypto.timingSafeEqual(received, expected);
  }

  // ─── Outbound messaging ───────────────────────────────────────────────

  async sendTextMessage(from: string, to: string, message: string): Promise<void> {
    const { transporter, sender } = await this.resolveTransporter(from);
    await transporter.sendTxtMessage(sender, to, this.sanitizeOutput(message));
  }

  /** Botones o lista. El cuerpo pasa por el mismo saneado que el texto libre. */
  async sendInteractiveMessage(from: string, to: string, message: InteractiveMessage): Promise<void> {
    const { transporter, sender } = await this.resolveTransporter(from);
    await transporter.sendInteractive(sender, to, {
      ...message,
      body: this.sanitizeOutput(message.body),
    });
  }

  /** Marca como leídos los mensajes entrantes y dispara el "escribiendo...", vía el
   * transporter del proveedor que le corresponde a `from`. */
  async markMessagesAsRead(from: string, messageIds: string[]): Promise<void> {
    if (messageIds.length === 0) return;
    const { transporter, sender } = await this.resolveTransporter(from);
    await transporter.markMessagesAsRead(sender, messageIds);
  }

  /**
   * Envía una plantilla aprobada.
   *
   * @param variables Valores por componente, en el orden de las variables de la plantilla.
   *   Ejemplo: `{ body: ['Juan', 'mañana a las 10 AM'] }`. En una plantilla `NAMED` cada valor
   *   viaja con el nombre de la variable que ocupa su posición en `template.variables.body`.
   *   Una plantilla con header `IMAGE` usa `variables.headerImage` si viene y, si no, su imagen
   *   guardada; en cualquier otra plantilla `headerImage` se ignora (Meta rechazaría el mensaje).
   * @throws TemplateNotSendableError si la plantilla no está aprobada o el envío no sabe armarla:
   *   se corta aquí, con un motivo claro, en vez de esperar el rechazo del proveedor.
   */
  async sendTemplateMessage(
    from: string,
    to: string,
    template: SendableTemplate,
    variables: WBTemplateVariables,
  ): Promise<void> {
    const reason = templateNotSendableReason(template, !!variables.headerImage);
    if (reason) throw new TemplateNotSendableError(reason);

    const { headerImage, ...rest } = variables;
    let resolvedHeaderImage: WBTemplateVariables['headerImage'];
    if (hasImageHeader(template)) {
      // `templateNotSendableReason` ya garantizó que hay una de las dos.
      resolvedHeaderImage = headerImage ?? {
        link: await this.templateHeaderImages.signedUrl(
          template.whatsAppConfigId,
          template.headerImageId ?? '',
          HEADER_IMAGE_SEND_TTL_SECONDS,
        ),
      };
    }

    const { transporter, sender } = await this.resolveTransporter(from);
    await transporter.sendTemplate(sender, to, {
      name: template.name,
      language: template.language,
      variables: { ...rest, ...(resolvedHeaderImage && { headerImage: resolvedHeaderImage }) },
      ...(template.parameterFormat === 'NAMED' && {
        bodyParameterNames: templateBodyVariableNames(template),
      }),
    });
  }

  /** El proveedor sale de la config del número remitente (`WhatsAppConfig.provider`). */
  private async resolveTransporter(
    from: string,
  ): Promise<{ transporter: IWBTransporter; sender: WBSender }> {
    const config = await this.getWhatsappConfigByPhoneNumber(from);
    if (!config) {
      throw new Error(`No hay WhatsAppConfig para el remitente ${maskPhone(from)}`);
    }
    return {
      transporter: this.transporterResolver.forProvider(config.provider),
      sender: {
        configId: config.id,
        phoneNumber: from,
        sessionData: await this.decryptSessionData(config),
      },
    };
  }

  /**
   * `sessionData` de la config con sus credenciales en claro, para usarlas en el momento (firmar,
   * llamar a Meta) y no guardarlas ni loguearlas. Todo lector de `sessionData` pasa por aquí (o por
   * `SecretFieldsCipher` cuando no puede depender de este servicio). Lanza si KMS no responde.
   */
  async decryptSessionData(
    config: Pick<WhatsAppConfig, 'id' | 'sessionData'>,
  ): Promise<WhatsAppConfig['sessionData']> {
    return this.secretFieldsCipher.decryptFields(
      config.sessionData,
      WHATSAPP_SESSION_SECRET_FIELDS,
      whatsappSessionContext(config.id),
    );
  }

  // ─── Template CRUD ────────────────────────────────────────────────────

  async createTemplate(
    whatsAppConfigId: string,
    data: {
      name: string;
      displayName?: string;
      language?: string;
      variables?: object;
      body?: string;
    },
  ): Promise<WhatsAppTemplate> {
    assertVariableNames(data);
    return this.prismaService.whatsAppTemplate.create({
      data: {
        whatsAppConfigId,
        name: data.name,
        displayName: data.displayName,
        language: data.language ?? 'es_MX',
        variables: data.variables ?? {},
        body: data.body,
      },
    });
  }

  async listTemplates(whatsAppConfigId: string): Promise<WhatsAppTemplate[]> {
    return this.prismaService.whatsAppTemplate.findMany({
      where: { whatsAppConfigId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getTemplate(id: string): Promise<WhatsAppTemplate | null> {
    return this.prismaService.whatsAppTemplate.findUnique({ where: { id } });
  }

  async updateTemplate(
    id: string,
    data: {
      name?: string;
      displayName?: string;
      language?: string;
      variables?: object;
      isActive?: boolean;
      body?: string;
    },
  ): Promise<WhatsAppTemplate> {
    // El texto y los nombres se revisan juntos aunque llegue solo uno: es la pareja la que cuadra.
    // Activar o renombrar una plantilla no los toca y no se detiene por ellos.
    if (data.variables !== undefined || data.body !== undefined) {
      const current = await this.prismaService.whatsAppTemplate.findUnique({
        where: { id },
        select: { body: true, variables: true, parameterFormat: true },
      });
      if (!current) throw new NotFoundException('Template not found');
      assertVariableNames({
        body: data.body ?? current.body,
        variables: data.variables ?? current.variables,
        parameterFormat: current.parameterFormat,
      });
    }
    return this.prismaService.whatsAppTemplate.update({ where: { id }, data });
  }

  async deleteTemplate(id: string): Promise<boolean> {
    try {
      await this.prismaService.whatsAppTemplate.delete({ where: { id } });
      return true;
    } catch (error) {
      this.logger.error('Error deleting WhatsApp template:', error);
      return false;
    }
  }

  /**
   * Convierte el Markdown que genera el agente al subconjunto de formato que
   * WhatsApp entiende:
   *   *negrita*   _cursiva_   ~tachado~   ```monoespaciado```
   *
   * Las construcciones sin equivalente en WhatsApp (títulos, enlaces, viñetas,
   * citas, líneas horizontales) se degradan a texto plano o a una aproximación
   * visual cercana.
   */
  sanitizeOutput(text: string): string {
    if (!text) return text;

    // Marcadores temporales para no reprocesar segmentos ya resueltos.
    const CODE = String.fromCharCode(0); // sentinela para bloques de código
    const BOLD = String.fromCharCode(1); // sentinela para negrita

    // 1. Aislar bloques de código (WhatsApp soporta ```) para no tocar su contenido.
    const codeBlocks: string[] = [];
    let output = text.replace(/```[\s\S]*?```/g, (match) => {
      codeBlocks.push(match);
      return `${CODE}${codeBlocks.length - 1}${CODE}`;
    });

    output = output
      // Títulos (#, ##, ...) → negrita en su propia línea.
      .replace(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/gm, `${BOLD}$1${BOLD}`)
      // Líneas horizontales (---, ***, ___) → se eliminan.
      .replace(/^\s*([-*_])\1{2,}\s*$/gm, '')
      // Viñetas de lista (-, *, +) → •.
      .replace(/^(\s*)[-*+]\s+/gm, '$1• ')
      // Negrita: **texto** o __texto__ → marcador (se resuelve a * al final).
      .replace(/\*\*(.+?)\*\*/g, `${BOLD}$1${BOLD}`)
      .replace(/__(.+?)__/g, `${BOLD}$1${BOLD}`)
      // Cursiva Markdown: *texto* → _texto_ (WhatsApp usa _ para cursiva).
      .replace(/\*(.+?)\*/g, '_$1_')
      // Tachado: ~~texto~~ → ~texto~.
      .replace(/~~(.+?)~~/g, '~$1~')
      // Código en línea: `texto` → texto (WhatsApp no soporta backtick simple).
      .replace(/`([^`]+?)`/g, '$1')
      // Imágenes: ![alt](url) → url.
      .replace(/!\[[^\]]*\]\((https?:\/\/[^\s)]+)\)/g, '$1')
      // Enlaces: [texto](url) → texto (url).
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1 ($2)');

    // 2. Resolver marcadores de negrita al formato de WhatsApp.
    output = output.split(BOLD).join('*');

    // 3. Restaurar los bloques de código.
    output = output.replace(
      new RegExp(`${CODE}(\\d+)${CODE}`, 'g'),
      (_, i) => codeBlocks[Number(i)],
    );

    return output;
  }

  /**
   * Ejecuta las acciones post-turno DECLARADAS en la config del workflow
   * (workflow.config.post_turn_actions) contra las variables persistidas de la
   * conversación. El Gateway es agnóstico: qué acción, con qué variable, con qué
   * texto y con qué frecuencia lo decide cada workflow en su config.
   *
   * Retrocompatibilidad: si el workflow NO declara post_turn_actions, se aplica
   * el comportamiento legacy (variables.media_url → enviar archivos una vez).
   */
  async handleActionsDerivatedFromMetadata(
    conversationId: string,
    organizationId: string,
    executionMetadata: JsonObject,
    whatsappInboundMessagePayload: IWBPayloadConsumer,
    workflowId?: string,
  ): Promise<void> {
    const clientNumber = whatsappInboundMessagePayload.getFromNumber();
    const ownerNumber = whatsappInboundMessagePayload.getToNumber();
    if (clientNumber === undefined || ownerNumber === undefined) {
      this.logger.error(
        'Client number or owner number is undefined in the WhatsApp inbound message payload.',
      );
      return;
    }

    const variables = ((executionMetadata ?? {})?.variables ?? {}) as Record<string, unknown>;
    if (Object.keys(variables).length === 0) {
      return;
    }

    // Acciones declaradas por el workflow (si hay workflowId disponible)
    let declaredActions: PostTurnAction[] | null = null;
    if (workflowId) {
      try {
        const workflow = await this.prismaService.workflow.findUnique({
          where: { id: workflowId },
          select: { config: true },
        });
        const configured = (workflow?.config as JsonObject | null)?.post_turn_actions;
        if (Array.isArray(configured)) {
          declaredActions = configured as unknown as PostTurnAction[];
        }
      } catch (error) {
        this.logger.error(`post_turn_actions: error cargando workflow ${workflowId}:`, error);
      }
    }

    if (declaredActions === null) {
      // Legacy: workflow sin post_turn_actions declaradas → comportamiento histórico
      await this.legacyMediaUrlAction(
        conversationId,
        organizationId,
        executionMetadata,
        ownerNumber,
        clientNumber,
      );
      return;
    }

    /**
     * El cliente SÍ recibe estos mensajes, así que tienen que quedar en el historial:
     * de lo contrario quien revise la conversación en el dashboard vería menos de lo
     * que realmente se envió. Se marcan en metadata con el id de la acción para poder
     * distinguirlos después de las respuestas del agente.
     */
    const sendAndRecord = async (actionId: string, text: string) => {
      await this.sendTextMessage(ownerNumber, clientNumber, text);
      try {
        await this.conversationsService.addMessage(conversationId, ChatRole.ASSISTANT, text, {
          postTurnAction: actionId,
        });
      } catch (error) {
        // El mensaje ya salió; no registrarlo no debe tumbar el resto de las acciones
        this.logger.error(
          `post_turn_actions: no se pudo registrar el mensaje de '${actionId}': ${(error as Error).message}`,
        );
      }
    };

    // Handlers que este canal (WhatsApp) ofrece a las acciones declaradas
    const handlers: Record<string, PostTurnActionHandler> = {
      send_drive_folder_media: async (triggerValue, params, actionId) => {
        const urls = Array.isArray(triggerValue) ? triggerValue : toText(triggerValue).split(',');
        const intro = toText(params.intro_message);
        if (intro) {
          await sendAndRecord(actionId, intro);
        }
        for (const url of urls) {
          const normalized = String(url).trim();
          if (!normalized) continue;
          await this.sendFolderMediaToUser(normalized, ownerNumber, clientNumber);
        }
      },
      send_text_message: async (_triggerValue, params, actionId) => {
        const text = toText(params.text);
        if (text) {
          await sendAndRecord(actionId, text);
        }
      },
    };

    const previousFlags = (executionMetadata?.postTurnActions as Record<string, boolean>) ?? {};

    const updatedFlags = await runPostTurnActions({
      actions: declaredActions,
      variables,
      doneFlags: previousFlags,
      handlers,
      log: (level, message) => this.logger[level](message),
    });

    if (JSON.stringify(updatedFlags) !== JSON.stringify(previousFlags)) {
      await this.conversationsService.update(organizationId, conversationId, {
        metadata: {
          ...executionMetadata,
          postTurnActions: updatedFlags,
        },
      });
    }
  }

  /** Comportamiento histórico (workflows sin post_turn_actions declaradas). */
  private async legacyMediaUrlAction(
    conversationId: string,
    organizationId: string,
    executionMetadata: JsonObject,
    ownerNumber: string,
    clientNumber: string,
  ): Promise<void> {
    const variables = (executionMetadata ?? {})?.variables;
    if ((variables as JsonObject)?.media_url && !executionMetadata?.media_url_sent) {
      const mediaUrlValue = (variables as JsonObject)?.media_url;
      const mediaUrls = Array.isArray(mediaUrlValue)
        ? mediaUrlValue
        : typeof mediaUrlValue === 'string' && mediaUrlValue.includes(',')
          ? mediaUrlValue.split(',')
          : [mediaUrlValue];

      let firstTime = true;
      for (const mediaUrl of mediaUrls) {
        if (firstTime) {
          // Sin await a propósito (el aviso no bloquea el envío de archivos), pero con catch:
          // sendTextMessage no atrapa sus errores y un rechazo sin manejar tumba el proceso.
          this.sendTextMessage(
            ownerNumber,
            clientNumber,
            'Te tratare de compartir algúnos archivos que son relevantes en relación a lo mencionado anteriormente.',
          ).catch((error: unknown) =>
            this.logger.error('No se pudo enviar el aviso de archivos por WhatsApp', error),
          );
          firstTime = false;
        }
        const normalizedMediaUrl = toText(mediaUrl).trim();
        if (!normalizedMediaUrl) {
          continue;
        }

        await this.sendFolderMediaToUser(normalizedMediaUrl, ownerNumber, clientNumber);
      }
      await this.conversationsService.update(organizationId, conversationId, {
        metadata: {
          ...executionMetadata,
          media_url_sent: true,
        },
      });
    }
  }

  /** Manda imágenes por enlace, en orden. Una que falle se registra y no detiene a las demás. */
  async sendImageLinks(
    fromPhoneNumber: string,
    toPhoneNumber: string,
    files: { name: string; link: string }[],
  ): Promise<void> {
    const { transporter, sender } = await this.resolveTransporter(fromPhoneNumber);
    await transporter.sendFiles(
      sender,
      toPhoneNumber,
      files.map((file) => ({ type: 'image' as const, name: file.name, link: file.link })),
    );
  }

  private async sendFolderMediaToUser(
    folderUrl: string,
    fromPhoneNumber: string,
    toPhoneNumber: string,
  ) {
    // 1. Obtener todos los archivos clasificados
    const files = await this.driveService.getFilesFromPublicFolder(folderUrl);

    this.logger.info(`Procesando ${files.length} archivos para el cliente.`);

    // 2. Descartar formatos no soportados y enviar el resto
    const sendable: WBFile[] = [];
    for (const file of files) {
      if (file.type === 'unknown') {
        this.logger.warn(
          `Archivo ignorado por formato no soportado: ${file.name} (${file.mimeType})`,
        );
        continue;
      }
      sendable.push({ type: file.type, name: file.name, link: file.downloadUrl });
    }

    const { transporter, sender } = await this.resolveTransporter(fromPhoneNumber);
    await transporter.sendFiles(sender, toPhoneNumber, sendable);
  }

  async updateConnectionStatusByPhoneNumber(
    phoneNumber: string,
    connectionStatus: WhatsAppConnectionStatus,
  ): Promise<boolean> {
    try {
      // Mismas variantes que el lookup: esto corre en la ruta de firma inválida, antes de
      // resolver la config, y con match exacto marcaba cero filas sin decir nada.
      await this.prismaService.whatsAppConfig.updateMany({
        where: { phoneNumber: { in: phoneNumberVariants(phoneNumber) }, deletedAt: null },
        data: { connectionStatus: connectionStatus },
      });
      return true;
    } catch (error) {
      this.logger.error('Error updating WhatsApp config connection status by phone number:', error);
      return false;
    }
  }

  async updateConnectionErrorByPhoneNumber(
    phoneNumber: string,
    connectionError: string,
  ): Promise<boolean> {
    try {
      await this.prismaService.whatsAppConfig.updateMany({
        where: { phoneNumber: { in: phoneNumberVariants(phoneNumber) }, deletedAt: null },
        data: { connectionError: connectionError },
      });
      return true;
    } catch (error) {
      this.logger.error('Error updating WhatsApp config connection status by phone number:', error);
      return false;
    }
  }
}
