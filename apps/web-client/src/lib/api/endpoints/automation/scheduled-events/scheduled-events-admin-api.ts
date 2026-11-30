import ApiRequestManager from '../../../api-request-manager';
import type { ApiResponse } from '@tesseract/types';
import type { ScheduledEventDto } from './scheduled-events-api';

export interface AdminScheduledEventDto extends Omit<ScheduledEventDto, 'level'> {
  level: 'PLATFORM_INTERNAL' | ScheduledEventDto['level'];
  organizationId: string | null;
  recurrence: string | null;
  recurrenceTimezone?: string | null;
}

/** Tool `scheduled_events` de un workflow (null si no la tiene) y plantillas asignables. */
export interface AdminEventsToolStatus {
  tool: {
    id: string;
    displayName: string;
    config: { templates?: { whatsapp?: string; messenger?: string } } | null;
  } | null;
  templates: {
    id: string;
    name: string;
    displayName: string | null;
    language: string;
    body: string | null;
    variables: { body?: string[] } | null;
    phoneNumber: string | null;
  }[];
}

/** Eventos de plataforma (acciones fijas) y estado del cierre obligatorio por organización. */
export interface PlatformEventsStatus {
  events: AdminScheduledEventDto[];
  enforcedClose: { organizations: number; withErrors: number };
}

export interface DispatchSummary {
  ensured: number;
  expired: number;
  orphansRequeued: number;
  stuckFailed: number;
  queued: number;
  failedToQueue: number;
  durationMs: number;
}

class ScheduledEventsAdminApi {
  public apiRequestManager: ApiRequestManager;

  constructor() {
    this.apiRequestManager = ApiRequestManager.getInstance();
  }

  public async list(query: {
    organizationId?: string;
    workflowId?: string;
    status?: string;
    level?: string;
    take?: number;
  }): Promise<AdminScheduledEventDto[]> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== '') params.append(key, String(value));
    }
    const result = await this.apiRequestManager.get<ApiResponse<AdminScheduledEventDto[]>>(
      `/admin/scheduled-events?${params.toString()}`,
    );
    return result.data.data ?? [];
  }

  public async getTool(organizationId: string, workflowId: string): Promise<AdminEventsToolStatus> {
    const result = await this.apiRequestManager.get<ApiResponse<AdminEventsToolStatus>>(
      `/admin/organizations/${organizationId}/workflows/${workflowId}/scheduled-events-tool`,
    );
    return result.data.data ?? { tool: null, templates: [] };
  }

  public async enableTool(organizationId: string, workflowId: string): Promise<void> {
    await this.apiRequestManager.post<ApiResponse<unknown>>(
      `/admin/organizations/${organizationId}/workflows/${workflowId}/scheduled-events-tool`,
      {},
    );
  }

  public async setTemplates(
    organizationId: string,
    toolId: string,
    templates: { whatsapp?: string | null },
  ): Promise<void> {
    await this.apiRequestManager.put<ApiResponse<unknown>>(
      `/admin/organizations/${organizationId}/scheduled-events-tool/${toolId}/templates`,
      templates,
    );
  }

  public async listPlatform(): Promise<PlatformEventsStatus> {
    const result = await this.apiRequestManager.get<ApiResponse<PlatformEventsStatus>>(
      '/admin/scheduled-events/platform',
    );
    return result.data.data ?? { events: [], enforcedClose: { organizations: 0, withErrors: 0 } };
  }

  public async updatePlatformSchedule(
    id: string,
    schedule: { recurrence?: string; timezone?: string },
  ): Promise<void> {
    await this.apiRequestManager.patch<ApiResponse<unknown>>(
      `/admin/scheduled-events/platform/${id}/schedule`,
      schedule,
    );
  }

  public async pausePlatform(id: string): Promise<void> {
    await this.apiRequestManager.post<ApiResponse<unknown>>(
      `/admin/scheduled-events/platform/${id}/pause`,
      {},
    );
  }

  public async resumePlatform(id: string): Promise<void> {
    await this.apiRequestManager.post<ApiResponse<unknown>>(
      `/admin/scheduled-events/platform/${id}/resume`,
      {},
    );
  }

  public async dispatchNow(): Promise<DispatchSummary | null> {
    const result = await this.apiRequestManager.post<ApiResponse<DispatchSummary>>(
      '/admin/scheduled-events/dispatch',
      {},
    );
    return result.data.data ?? null;
  }
}

export default ScheduledEventsAdminApi;
