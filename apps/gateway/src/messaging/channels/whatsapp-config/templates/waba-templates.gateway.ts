import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { WhatsAppConfig } from '@tesseract/database';
import { TemplateComponentPayload } from '@tesseract/types';
import { isAxiosError } from 'axios';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger } from 'winston';
import { httpErrorDetail } from '@/platform/common/utils/error-message';
import { normalizePhone } from '@/platform/common/utils/normalize-phone';
import { WhatsappConfigService } from '../whatsapp-config.service';
import { MetaGraphClient } from '../meta/meta-graph.client';
import { YCloudPartnerClient } from '../ycloud/ycloud-partner.client';
import { MetaSessionData } from '../whatsapp-session-data';
import { RawRemoteTemplate } from './remote-template';

/** Un id de WABA es numérico. Se valida antes de meterlo en una URL. */
export const WABA_ID_PATTERN = /^\d{5,25}$/;

/** Con qué se habla con la WABA de un número, ya validado. El token nunca sale de aquí a un log. */
export type WabaAccess =
  | { provider: 'meta'; wabaId: string; accessToken: string }
  | { provider: 'ycloud'; wabaId: string };

/** Lo que se manda para crear una plantilla. Siempre posicional. */
export interface NewRemoteTemplate {
  name: string;
  language: string;
  category: string;
  components: TemplateComponentPayload[];
}

/** Lo que responde el proveedor al crear. */
export interface CreatedRemoteTemplate {
  externalId: string | null;
  status: string;
  category: string | null;
}

/** La plantilla a editar, como está guardada. */
export interface RemoteTemplateRef {
  externalId: string | null;
  name: string;
  language: string;
}

/** Un id de plantilla de Meta es numérico. Se valida antes de meterlo en una URL. */
const TEMPLATE_ID_PATTERN = /^\d{1,30}$/;

/** Meta: "ya existe una plantilla con ese nombre en ese idioma". */
const META_DUPLICATE_SUBCODE = 2388024;

/**
 * Todo lo que se hace con las plantillas de la WABA de un número (listar, crear), por Meta con el
 * token del número o por YCloud con la llave de partner. Antes de cualquier llamada confirma que el
 * número pertenece a esa WABA: un `wabaId` mal capturado leería o crearía plantillas de otro negocio.
 */
@Injectable()
export class WabaTemplatesGateway {
  constructor(
    private readonly whatsappConfigService: WhatsappConfigService,
    private readonly metaGraph: MetaGraphClient,
    private readonly ycloudPartner: YCloudPartnerClient,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
  ) {}

  /** Valida `wabaId`, credenciales y que el número sea de esa WABA. */
  async access(config: WhatsAppConfig): Promise<WabaAccess> {
    const wabaId = config.wabaId?.trim();
    if (!wabaId) {
      throw new BadRequestException('The number has no WhatsApp Business Account ID (wabaId)');
    }
    if (!WABA_ID_PATTERN.test(wabaId)) {
      throw new BadRequestException('The saved wabaId is not a valid WhatsApp Business Account ID');
    }

    if (config.provider === 'meta') {
      const session = (await this.whatsappConfigService.decryptSessionData(
        config,
      )) as Partial<MetaSessionData> | null;
      const accessToken = session?.accessToken;
      const phoneNumberId = session?.phoneNumberId;
      if (!accessToken || !phoneNumberId) {
        throw new BadRequestException('The Meta number is missing its access token or phone number ID');
      }
      const ids = await this.call('meta', wabaId, () =>
        this.metaGraph.listPhoneNumberIds(wabaId, accessToken),
      );
      if (!ids.includes(phoneNumberId)) {
        throw new BadRequestException('The number does not belong to that WhatsApp Business Account');
      }
      return { provider: 'meta', wabaId, accessToken };
    }

    if (config.provider === 'ycloud') {
      const numbers = await this.call('ycloud', wabaId, () =>
        this.ycloudPartner.listPhoneNumbers(wabaId),
      );
      const phone = normalizePhone(config.phoneNumber);
      if (!numbers.some((number) => normalizePhone(number.phoneNumber) === phone)) {
        throw new BadRequestException('The number does not belong to that WhatsApp Business Account');
      }
      return { provider: 'ycloud', wabaId };
    }

    throw new BadRequestException(`Unsupported WhatsApp provider: ${config.provider}`);
  }

  async listTemplates(access: WabaAccess): Promise<RawRemoteTemplate[]> {
    return this.call(access.provider, access.wabaId, () =>
      access.provider === 'meta'
        ? this.metaGraph.listTemplates(access.wabaId, access.accessToken)
        : this.ycloudPartner.listTemplates(access.wabaId),
    );
  }

  async createTemplate(access: WabaAccess, template: NewRemoteTemplate): Promise<CreatedRemoteTemplate> {
    return this.call(access.provider, access.wabaId, async () => {
      if (access.provider === 'meta') {
        const created = await this.metaGraph.createTemplate(access.wabaId, access.accessToken, {
          ...template,
          parameter_format: 'POSITIONAL',
        });
        return {
          externalId: created.id ?? null,
          status: created.status?.toUpperCase() ?? 'PENDING',
          category: created.category?.toUpperCase() ?? null,
        };
      }
      const created = await this.ycloudPartner.createTemplate({ wabaId: access.wabaId, ...template });
      return {
        externalId: created.officialTemplateId ?? null,
        status: created.status?.toUpperCase() ?? 'PENDING',
        category: created.category?.toUpperCase() ?? null,
      };
    });
  }

  /**
   * Edita una plantilla: los `components` reemplazan a los anteriores y vuelve a revisión. Siempre
   * posicional. La categoría no se toca: Meta no la deja cambiar en una aprobada y YCloud nunca.
   * Devuelve el estado en que quedó (Meta no lo dice: queda en revisión).
   */
  async editTemplate(
    access: WabaAccess,
    template: RemoteTemplateRef,
    components: TemplateComponentPayload[],
  ): Promise<{ status: string }> {
    if (access.provider === 'meta') {
      const templateId = template.externalId ?? '';
      if (!TEMPLATE_ID_PATTERN.test(templateId)) {
        throw new BadRequestException('The template has no Meta template ID; import it first');
      }
      await this.call('meta', access.wabaId, () =>
        this.metaGraph.editTemplate(templateId, access.accessToken, {
          components,
          parameter_format: 'POSITIONAL',
        }),
      );
      return { status: 'PENDING' };
    }
    const edited = await this.call('ycloud', access.wabaId, () =>
      this.ycloudPartner.editTemplate(access.wabaId, template.name, template.language, { components }),
    );
    return { status: edited.status?.toUpperCase() ?? 'PENDING' };
  }

  /**
   * Corre la llamada y traduce el rechazo del proveedor: el detalle va al log y, resumido, al super
   * admin, que es quien tiene que corregir el token, el `wabaId` o la plantilla. Nunca lleva el token.
   */
  private async call<T>(provider: string, wabaId: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error(
        `Llamada a la WABA ${wabaId} (${provider}) rechazada: ${httpErrorDetail(error)}`,
      );
      if (isMetaDuplicate(error)) {
        throw new ConflictException(
          'A template with this name already exists in that language in the WhatsApp Business Account',
        );
      }
      throw new BadGatewayException(`${provider} rejected the request: ${providerMessage(error)}`);
    }
  }
}

interface ProviderErrorBody {
  error?: { message?: string; error_user_msg?: string; error_subcode?: number };
  message?: string;
}

function errorBodyOf(error: unknown): ProviderErrorBody | undefined {
  return isAxiosError(error) ? (error.response?.data as ProviderErrorBody | undefined) : undefined;
}

function isMetaDuplicate(error: unknown): boolean {
  return errorBodyOf(error)?.error?.error_subcode === META_DUPLICATE_SUBCODE;
}

/** El mensaje que dio el proveedor (el pensado para personas, si lo hay), sin el resto. */
function providerMessage(error: unknown): string {
  if (!isAxiosError(error)) return 'unexpected error';
  const data = errorBodyOf(error);
  return (
    data?.error?.error_user_msg ??
    data?.error?.message ??
    data?.message ??
    `HTTP ${error.response?.status ?? 'error'}`
  );
}
