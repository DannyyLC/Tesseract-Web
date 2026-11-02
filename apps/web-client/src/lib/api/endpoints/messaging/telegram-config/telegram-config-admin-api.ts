import ApiRequestManager from '@/lib/api/api-request-manager';
import type { ApiResponse } from '@tesseract/types';
import type { TelegramConfigDto } from './telegram-config';

export interface CreateTelegramConfigAdminInput {
  botToken: string;
  workflowId?: string;
  displayName?: string;
  description?: string;
}

export interface UpdateTelegramConfigAdminInput {
  displayName?: string;
  description?: string;
  /** Tri-estado: ausente no toca, `null` desasigna, string reasigna. */
  workflowId?: string | null;
  /** Vacío/ausente conserva el actual: el backend nunca lo devuelve. */
  botToken?: string;
}

/**
 * Bots de Telegram de una organización, para el super admin — tab "Canales" en
 * /admin/organizaciones/:id. La organización viaja en la URL, no en el JWT (misma
 * diferencia que `WhatsappConfigAdminApi` frente a la API del cliente).
 */
class TelegramConfigAdminApi {
  public apiRequestManager: ApiRequestManager;

  constructor() {
    this.apiRequestManager = ApiRequestManager.getInstance();
  }

  private base(organizationId: string): string {
    return `/admin/organizations/${organizationId}/telegram`;
  }

  async list(organizationId: string): Promise<TelegramConfigDto[]> {
    const result = await this.apiRequestManager.get<ApiResponse<TelegramConfigDto[]>>(
      this.base(organizationId),
    );
    return result.data.data ?? [];
  }

  async create(
    organizationId: string,
    data: CreateTelegramConfigAdminInput,
  ): Promise<TelegramConfigDto | null> {
    const result = await this.apiRequestManager.post<ApiResponse<TelegramConfigDto>>(
      this.base(organizationId),
      data,
    );
    return result.data.data ?? null;
  }

  async update(
    organizationId: string,
    configId: string,
    data: UpdateTelegramConfigAdminInput,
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

  /** Aprueba un bot dado de alta por el cliente: desde aquí recibe y envía mensajes. */
  async approve(organizationId: string, configId: string): Promise<boolean> {
    const result = await this.apiRequestManager.patch<ApiResponse<boolean>>(
      `${this.base(organizationId)}/${configId}/approve`,
      {},
    );
    return result.data.data ?? false;
  }

  async registerWebhook(organizationId: string, configId: string): Promise<boolean> {
    const result = await this.apiRequestManager.post<ApiResponse<{ webhookUrl: string }>>(
      `${this.base(organizationId)}/${configId}/webhook/register`,
      {},
    );
    return Boolean(result.data.data);
  }
}

export default TelegramConfigAdminApi;
