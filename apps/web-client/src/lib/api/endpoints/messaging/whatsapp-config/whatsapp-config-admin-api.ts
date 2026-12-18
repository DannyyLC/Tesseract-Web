import { unwrapData } from '@/lib/api/unwrap-data';
import ApiRequestManager from '@/lib/api/api-request-manager';

const API_URL = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3000/api';
import type {
  ApiResponse,
  WhatsAppConfig,
  WhatsAppTemplate,
  WhatsAppTemplateDraft,
  WhatsAppTemplateImportSummary,
  WhatsAppTemplateStatusRefresh,
} from '@tesseract/types';

export type WhatsappProvider = 'ycloud' | 'meta';

export interface CreateWhatsappConfigAdminInput {
  phoneNumber: string;
  /** Un número nace ligado a un workflow. Reasignar/desasignar después sí es opcional. */
  workflowId: string;
  displayName?: string;
  description?: string;
  /** Ausente = ycloud. Con `meta` los tres campos siguientes son obligatorios. */
  provider?: WhatsappProvider;
  /** WABA del número. Opcional; sin él no se pueden importar sus plantillas. */
  wabaId?: string;
  phoneNumberId?: string;
  appSecret?: string;
  accessToken?: string;
}

export interface UpdateWhatsappConfigAdminInput {
  /** Ausente = no lo toca. Es la llave con la que el webhook resuelve la cuenta. */
  phoneNumber?: string;
  displayName?: string;
  description?: string;
  /** Tri-estado: ausente no toca, `null` desasigna, string reasigna. */
  workflowId?: string | null;
  /** Tri-estado igual que `workflowId`: `null` lo borra. */
  wabaId?: string | null;
  /**
   * Solo para números de Meta, y parciales: lo ausente se conserva. El backend nunca devuelve
   * los secretos, así que "no mandar" es la forma de dejar el valor actual.
   */
  phoneNumberId?: string;
  appSecret?: string;
  accessToken?: string;
}

export interface CreateTemplateAdminInput {
  name: string;
  displayName?: string;
  language?: string;
  variables?: { body?: string[]; header?: string[]; buttons?: string[] };
  body?: string;
}

export interface UpdateTemplateAdminInput {
  name?: string;
  displayName?: string;
  language?: string;
  variables?: { body?: string[]; header?: string[]; buttons?: string[] };
  body?: string;
  isActive?: boolean;
}

/**
 * Canales de WhatsApp de una organización, para el super admin — tab "Canales" en
 * /admin/organizaciones/:id. La organización viaja en la URL, no en el JWT: es la
 * misma diferencia que ya existe entre organizations-api.ts y organizations-admin-api.ts.
 */
class WhatsappConfigAdminApi {
  public apiRequestManager: ApiRequestManager;

  constructor() {
    this.apiRequestManager = ApiRequestManager.getInstance();
  }

  private base(organizationId: string): string {
    return `/admin/organizations/${organizationId}/whatsapp`;
  }

  async list(organizationId: string): Promise<WhatsAppConfig[]> {
    const result = await this.apiRequestManager.get<ApiResponse<WhatsAppConfig[]>>(
      this.base(organizationId),
    );
    return result.data.data ?? [];
  }

  async create(
    organizationId: string,
    data: CreateWhatsappConfigAdminInput,
  ): Promise<WhatsAppConfig> {
    const result = await this.apiRequestManager.post<ApiResponse<WhatsAppConfig>>(
      this.base(organizationId),
      data,
    );
    return unwrapData(result);
  }

  async update(
    organizationId: string,
    configId: string,
    data: UpdateWhatsappConfigAdminInput,
  ): Promise<boolean> {
    const result = await this.apiRequestManager.patch<ApiResponse<boolean>>(
      `${this.base(organizationId)}/${configId}`,
      data,
    );
    return result.data.data ?? false;
  }

  async remove(organizationId: string, configId: string): Promise<boolean> {
    const result = await this.apiRequestManager.delete<ApiResponse<boolean>>(
      `${this.base(organizationId)}/${configId}`,
    );
    return result.data.data ?? false;
  }

  async setActive(organizationId: string, configId: string, isActive: boolean): Promise<boolean> {
    const result = await this.apiRequestManager.patch<ApiResponse<boolean>>(
      `${this.base(organizationId)}/${configId}/active`,
      { isActive },
    );
    return result.data.data ?? false;
  }

  /** Aprueba un número dado de alta por el cliente: desde aquí recibe y envía mensajes. */
  async approve(organizationId: string, configId: string): Promise<boolean> {
    const result = await this.apiRequestManager.patch<ApiResponse<boolean>>(
      `${this.base(organizationId)}/${configId}/approve`,
      {},
    );
    return result.data.data ?? false;
  }

  async listTemplates(organizationId: string, configId: string): Promise<WhatsAppTemplate[]> {
    const result = await this.apiRequestManager.get<ApiResponse<WhatsAppTemplate[]>>(
      `${this.base(organizationId)}/${configId}/templates`,
    );
    return result.data.data ?? [];
  }

  /** Trae las plantillas de la WABA del número (Meta o YCloud) y las guarda. */
  async importTemplates(
    organizationId: string,
    configId: string,
  ): Promise<WhatsAppTemplateImportSummary> {
    const result = await this.apiRequestManager.post<ApiResponse<WhatsAppTemplateImportSummary>>(
      `${this.base(organizationId)}/${configId}/templates/import`,
      {},
    );
    return unwrapData(result);
  }

  /** Crea la plantilla en la WABA del número (siempre posicional) y la guarda en revisión. */
  async createRemoteTemplate(
    organizationId: string,
    configId: string,
    draft: WhatsAppTemplateDraft,
  ): Promise<WhatsAppTemplate> {
    const result = await this.apiRequestManager.post<ApiResponse<WhatsAppTemplate>>(
      `${this.base(organizationId)}/${configId}/templates/remote`,
      draft,
    );
    return unwrapData(result);
  }

  /** Edita la plantilla en la WABA (reemplaza sus componentes) y la manda de nuevo a revisión. */
  async editRemoteTemplate(
    organizationId: string,
    templateId: string,
    draft: WhatsAppTemplateDraft,
  ): Promise<WhatsAppTemplate> {
    const result = await this.apiRequestManager.patch<ApiResponse<WhatsAppTemplate>>(
      `${this.base(organizationId)}/templates/${templateId}/remote`,
      draft,
    );
    return unwrapData(result);
  }

  /**
   * Sube la imagen del header de una plantilla (cuerpo binario, como las de los catálogos). Solo la
   * guarda: su id va en el borrador (`headerImageId`) o se asigna con `setTemplateHeaderImage`.
   */
  async uploadTemplateHeaderImage(organizationId: string, configId: string, file: Blob): Promise<string> {
    const result = await this.apiRequestManager.put<ApiResponse<{ imageId: string }>>(
      `${this.base(organizationId)}/${configId}/templates/header-image`,
      file,
      { headers: { 'Content-Type': 'application/octet-stream' }, timeout: 120_000 },
    );
    return unwrapData(result).imageId;
  }

  /** URL de una imagen de header, para un `<img>`. La cookie de sesión viaja sola. */
  templateHeaderImageUrl(organizationId: string, configId: string, imageId: string): string {
    return `${API_URL}${this.base(organizationId)}/${configId}/templates/header-image/${imageId}`;
  }

  /** La imagen que se envía por defecto en una plantilla con header de imagen. No pasa por Meta. */
  async setTemplateHeaderImage(
    organizationId: string,
    templateId: string,
    imageId: string,
  ): Promise<WhatsAppTemplate> {
    const result = await this.apiRequestManager.patch<ApiResponse<WhatsAppTemplate>>(
      `${this.base(organizationId)}/templates/${templateId}/header-image`,
      { imageId },
    );
    return unwrapData(result);
  }

  /** Consulta en la WABA el estado de revisión de las plantillas ya guardadas. */
  async refreshTemplateStatuses(
    organizationId: string,
    configId: string,
  ): Promise<WhatsAppTemplateStatusRefresh> {
    const result = await this.apiRequestManager.post<ApiResponse<WhatsAppTemplateStatusRefresh>>(
      `${this.base(organizationId)}/${configId}/templates/refresh-status`,
      {},
    );
    return unwrapData(result);
  }

  async createTemplate(
    organizationId: string,
    configId: string,
    data: CreateTemplateAdminInput,
  ): Promise<WhatsAppTemplate> {
    const result = await this.apiRequestManager.post<ApiResponse<WhatsAppTemplate>>(
      `${this.base(organizationId)}/${configId}/templates`,
      data,
    );
    return unwrapData(result);
  }

  async updateTemplate(
    organizationId: string,
    templateId: string,
    data: UpdateTemplateAdminInput,
  ): Promise<WhatsAppTemplate> {
    const result = await this.apiRequestManager.patch<ApiResponse<WhatsAppTemplate>>(
      `${this.base(organizationId)}/templates/${templateId}`,
      data,
    );
    return unwrapData(result);
  }

  async deleteTemplate(organizationId: string, templateId: string): Promise<boolean> {
    const result = await this.apiRequestManager.delete<ApiResponse<boolean>>(
      `${this.base(organizationId)}/templates/${templateId}`,
    );
    return result.data.data ?? false;
  }
}

export default WhatsappConfigAdminApi;
