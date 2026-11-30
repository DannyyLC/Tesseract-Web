import { ApiResponse } from '@tesseract/types';
import ApiRequestManager from '../../../api-request-manager';

export interface CreateTelegramConfigDto {
  workflowId: string;
  botToken: string;
  displayName?: string;
  description?: string;
}

/**
 * Edición de un bot ya dado de alta. Todo es opcional. `botToken` vacío significa
 * "conserva el actual": el backend nunca lo devuelve, así que el formulario no puede
 * mostrarlo.
 */
export interface UpdateTelegramConfigDto {
  displayName?: string;
  description?: string;
  botToken?: string;
}

/** Lo que devuelve `GET /telegram-config/list/:workflowId` (sin credenciales). */
export interface TelegramConfigDto {
  id: string;
  botUsername: string | null;
  displayName: string | null;
  description: string | null;
  webhookUrl: string | null;
  connectionStatus: 'CONNECTED' | 'DISCONNECTED' | 'ERROR';
  lastConnectedAt: string | null;
  connectionError: string | null;
  isActive: boolean;
  /** NULL = pendiente de aprobación de un super admin: el bot no recibe ni envía nada. */
  approvedAt: string | null;
  defaultWorkflowId: string | null;
  organizationId: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  credentials: { hasBotToken: boolean; hasWebhookSecret: boolean };
}

class TelegramConfigApi {
  public apiRequestManager: ApiRequestManager;
  private static BASE_URL = '/telegram-config';

  constructor() {
    this.apiRequestManager = ApiRequestManager.getInstance();
  }

  /** Devuelve el id del bot creado, que hace falta para registrar su webhook. */
  async addTelegramConfiguration(
    telegramConfig: CreateTelegramConfigDto,
  ): Promise<{ id: string } | null> {
    const result = await this.apiRequestManager.post<ApiResponse<{ id: string } | null>>(
      `${TelegramConfigApi.BASE_URL}/create-config`,
      telegramConfig,
    );

    return result.data.data ?? null;
  }

  async updateTelegramConfiguration(
    id: string,
    telegramConfig: UpdateTelegramConfigDto,
  ): Promise<boolean> {
    const result = await this.apiRequestManager.patch<ApiResponse<boolean>>(
      `${TelegramConfigApi.BASE_URL}/${id}`,
      telegramConfig,
    );

    return result.data.data || false;
  }

  async getTelegramConfigurationsByWorkflowId(
    workflowId: string,
  ): Promise<TelegramConfigDto[] | null> {
    const result = await this.apiRequestManager.get<ApiResponse<TelegramConfigDto[]>>(
      `${TelegramConfigApi.BASE_URL}/list/${workflowId}`,
    );

    return result.data.data || null;
  }

  async deleteTelegramConfiguration(id: string): Promise<boolean> {
    const result = await this.apiRequestManager.delete<ApiResponse<boolean>>(
      `${TelegramConfigApi.BASE_URL}/${id}`,
    );

    return result.data.data || false;
  }

  async updateIsActiveStatus(id: string, isActive: boolean): Promise<boolean> {
    const result = await this.apiRequestManager.patch<ApiResponse<boolean>>(
      `${TelegramConfigApi.BASE_URL}/${id}/isActive`,
      { isActive },
    );

    return result.data.data || false;
  }

  /** Telegram necesita un `setWebhook` por bot: sin él el bot no recibe mensajes. */
  async registerWebhook(id: string): Promise<boolean> {
    const result = await this.apiRequestManager.post<ApiResponse<{ webhookUrl: string } | boolean>>(
      `${TelegramConfigApi.BASE_URL}/${id}/webhook/register`,
      {},
    );

    return Boolean(result.data.data);
  }

  async unregisterWebhook(id: string): Promise<boolean> {
    const result = await this.apiRequestManager.delete<ApiResponse<boolean>>(
      `${TelegramConfigApi.BASE_URL}/${id}/webhook`,
    );

    return result.data.data || false;
  }
}

export default TelegramConfigApi;
