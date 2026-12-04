import { unwrapData } from '@/lib/api/unwrap-data';
import {
  ApiResponse,
  ClaimOnboardingWabaDto,
  CreateEmbeddedSignupLinkDto,
  WhatsAppConfig,
  WhatsAppEmbeddedSignupLink,
  WhatsAppOnboardingSessionView,
  WhatsAppTemplate,
} from '@tesseract/types';
import ApiRequestManager from '../../../api-request-manager';

/**
 * Datos de presentación del número. El teléfono no se edita desde aquí.
 *
 * `workflowId` es tri-estado: ausente no lo toca, `null` desasigna el workflow por
 * defecto, string lo reasigna.
 */
export interface UpdateWhatsappConfigDto {
  displayName?: string;
  description?: string;
  workflowId?: string | null;
  /** Ver el comentario del mismo campo en `WhatsAppConfig` (`@tesseract/types`). */
  isDefaultForOutbound?: boolean;
}

export interface CreateTemplateInput {
  name: string;
  displayName?: string;
  language?: string;
  variables?: { body?: string[]; header?: string[]; buttons?: string[] };
}

export interface UpdateTemplateInput {
  name?: string;
  displayName?: string;
  language?: string;
  variables?: { body?: string[]; header?: string[]; buttons?: string[] };
  isActive?: boolean;
}

class WhatsappConfigApi {
  public apiRequestManager: ApiRequestManager;
  private static BASE_URL = '/whatsapp-config';

  constructor() {
    this.apiRequestManager = ApiRequestManager.getInstance();
  }

  // ─── Embedded Signup (YCloud) ─────────────────────────────────────────

  /** Abre un intento de alta y devuelve el link para `YCloudOnboarding.open`. */
  async createEmbeddedSignupLink(
    input: CreateEmbeddedSignupLinkDto,
  ): Promise<WhatsAppEmbeddedSignupLink> {
    const result = await this.apiRequestManager.post<ApiResponse<WhatsAppEmbeddedSignupLink>>(
      `${WhatsappConfigApi.BASE_URL}/embedded-signup/links`,
      input,
    );
    return unwrapData(result);
  }

  /**
   * Reporta la WABA que el SDK entregó al navegador con `CONNECTED`. Sin esto el gateway no puede
   * saber a qué sesión pertenece la vinculación que confirma el webhook.
   */
  async claimEmbeddedSignupWaba(
    sessionId: string,
    claim: ClaimOnboardingWabaDto,
  ): Promise<WhatsAppOnboardingSessionView> {
    const result = await this.apiRequestManager.post<ApiResponse<WhatsAppOnboardingSessionView>>(
      `${WhatsappConfigApi.BASE_URL}/embedded-signup/sessions/${sessionId}/claim`,
      claim,
    );
    return unwrapData(result);
  }

  /** Estado del intento de alta: pasa a CONNECTED/FAILED cuando llega el webhook de YCloud. */
  async getEmbeddedSignupSession(sessionId: string): Promise<WhatsAppOnboardingSessionView> {
    const result = await this.apiRequestManager.get<ApiResponse<WhatsAppOnboardingSessionView>>(
      `${WhatsappConfigApi.BASE_URL}/embedded-signup/sessions/${sessionId}`,
    );
    return unwrapData(result);
  }

  async updateWhatsappConfiguration(
    id: string,
    whatsappConfig: UpdateWhatsappConfigDto,
  ): Promise<boolean> {
    const result = await this.apiRequestManager.patch<ApiResponse<boolean>>(
      `${WhatsappConfigApi.BASE_URL}/${id}`,
      whatsappConfig,
    );
    return result.data.data || false;
  }

  async getWhatsappConfigurationsByWorkflowId(
    workflowId: string,
  ): Promise<WhatsAppConfig[] | null> {
    const result = await this.apiRequestManager.get<ApiResponse<WhatsAppConfig[]>>(
      `${WhatsappConfigApi.BASE_URL}/list/${workflowId}`,
    );
    return result.data.data || null;
  }

  async deleteWhatsappConfiguration(id: string): Promise<boolean> {
    const result = await this.apiRequestManager.delete<ApiResponse<boolean>>(
      `${WhatsappConfigApi.BASE_URL}/${id}`,
    );
    return result.data.data || false;
  }

  async updateIsActiveStatus(id: string, isActive: boolean): Promise<boolean> {
    const result = await this.apiRequestManager.patch<ApiResponse<boolean>>(
      `${WhatsappConfigApi.BASE_URL}/${id}/isActive`,
      { isActive },
    );
    return result.data.data || false;
  }

  // ─── Templates ────────────────────────────────────────────────────────

  async createTemplate(configId: string, data: CreateTemplateInput): Promise<WhatsAppTemplate> {
    const result = await this.apiRequestManager.post<ApiResponse<WhatsAppTemplate>>(
      `${WhatsappConfigApi.BASE_URL}/${configId}/templates`,
      data,
    );
    return unwrapData(result);
  }

  async listTemplates(configId: string): Promise<WhatsAppTemplate[]> {
    const result = await this.apiRequestManager.get<ApiResponse<WhatsAppTemplate[]>>(
      `${WhatsappConfigApi.BASE_URL}/${configId}/templates`,
    );
    return result.data.data ?? [];
  }

  async updateTemplate(templateId: string, data: UpdateTemplateInput): Promise<WhatsAppTemplate> {
    const result = await this.apiRequestManager.patch<ApiResponse<WhatsAppTemplate>>(
      `${WhatsappConfigApi.BASE_URL}/templates/${templateId}`,
      data,
    );
    return unwrapData(result);
  }

  async deleteTemplate(templateId: string): Promise<boolean> {
    const result = await this.apiRequestManager.delete<ApiResponse<boolean>>(
      `${WhatsappConfigApi.BASE_URL}/templates/${templateId}`,
    );
    return result.data.data || false;
  }
}

export default WhatsappConfigApi;
