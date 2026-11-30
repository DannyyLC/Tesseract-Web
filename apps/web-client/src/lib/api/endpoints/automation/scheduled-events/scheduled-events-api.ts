import ApiRequestManager from '../../../api-request-manager';
import type { ApiResponse } from '@tesseract/types';

export type ScheduledEventStatus =
  | 'PENDING'
  | 'QUEUED'
  | 'RUNNING'
  | 'DONE'
  | 'EXPIRED'
  | 'FAILED'
  | 'PAUSED';
export type ScheduledEventActorType = 'USER' | 'AGENT' | 'SYSTEM';

/** Evento programado tal como lo devuelve el gateway (ver `toEventView`). */
export interface ScheduledEventDto {
  id: string;
  level: 'PLATFORM_ENFORCED' | 'ORGANIZATION' | 'WORKFLOW' | 'CONVERSATION';
  action: string;
  status: ScheduledEventStatus;
  dueAt: string;
  notes: string | null;
  toleranceMinutes: number | null;
  conversationId: string | null;
  workflowId: string | null;
  createdByType: ScheduledEventActorType;
  createdById: string | null;
  updatedByType: ScheduledEventActorType | null;
  executedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledEventLimits {
  maxPendingPerConversation: number;
  horizonDays: number;
  toleranceMinMinutes: number;
  toleranceMaxMinutes: number;
  toleranceDefaultMinutes: number;
  minSeparationMinutes: number;
  maxNoteLength: number;
}

export interface CreateScheduledEventInput {
  conversationId: string;
  /**
   * "AAAA-MM-DDTHH:MM" sin zona: el gateway lo interpreta en la zona del workflow, no en la del
   * navegador de quien agenda.
   */
  dueAtLocal: string;
  notes?: string;
  toleranceMinutes?: number;
}

export interface UpdateScheduledEventInput {
  /** Igual que en el alta: sin zona, en la del workflow. */
  dueAtLocal?: string;
  notes?: string | null;
  toleranceMinutes?: number;
}

class ScheduledEventsApi {
  public apiRequestManager: ApiRequestManager;
  private static BASE_URL = '/scheduled-events';

  constructor() {
    this.apiRequestManager = ApiRequestManager.getInstance();
  }

  public async listForConversation(conversationId: string): Promise<ScheduledEventDto[]> {
    const params = new URLSearchParams({ conversationId, take: '50' });
    const result = await this.apiRequestManager.get<ApiResponse<ScheduledEventDto[]>>(
      `${ScheduledEventsApi.BASE_URL}?${params.toString()}`,
    );
    return result.data.data ?? [];
  }

  public async limits(): Promise<ScheduledEventLimits | null> {
    const result = await this.apiRequestManager.get<ApiResponse<ScheduledEventLimits>>(
      `${ScheduledEventsApi.BASE_URL}/limits`,
    );
    return result.data.data ?? null;
  }

  public async create(input: CreateScheduledEventInput): Promise<ScheduledEventDto | null> {
    const result = await this.apiRequestManager.post<ApiResponse<ScheduledEventDto>>(
      ScheduledEventsApi.BASE_URL,
      input,
    );
    return result.data.data ?? null;
  }

  public async update(
    id: string,
    input: UpdateScheduledEventInput,
  ): Promise<ScheduledEventDto | null> {
    const result = await this.apiRequestManager.patch<ApiResponse<ScheduledEventDto>>(
      `${ScheduledEventsApi.BASE_URL}/${id}`,
      input,
    );
    return result.data.data ?? null;
  }

  public async remove(id: string): Promise<void> {
    await this.apiRequestManager.delete<ApiResponse<unknown>>(
      `${ScheduledEventsApi.BASE_URL}/${id}`,
    );
  }
}

export default ScheduledEventsApi;
