import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { ScheduledEventLevel, ScheduledEventStatus } from '@tesseract/database';

/** Formato de `dueAtLocal`: fecha y hora sin zona, como las da `<input type="datetime-local">`. */
const LOCAL_DATETIME = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/;
const LOCAL_DATETIME_MESSAGE = 'dueAtLocal debe tener el formato AAAA-MM-DDTHH:MM';

/**
 * Alta desde el panel: un evento en una conversación.
 *
 * La fecha va **sin zona** y se interpreta en la zona del workflow, igual que cuando la elige el
 * agente: "14:00" son las 14:00 donde está el workflow, sin importar dónde esté quien lo agenda.
 */
export class CreateScheduledEventDto {
  @IsUUID()
  conversationId: string;

  @Matches(LOCAL_DATETIME, { message: LOCAL_DATETIME_MESSAGE })
  dueAtLocal: string;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsInt()
  toleranceMinutes?: number;
}

export class UpdateScheduledEventDto {
  /** Igual que en el alta: sin zona, en la del workflow. */
  @IsOptional()
  @Matches(LOCAL_DATETIME, { message: LOCAL_DATETIME_MESSAGE })
  dueAtLocal?: string;

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  notes?: string | null;

  @IsOptional()
  @IsInt()
  toleranceMinutes?: number;
}

export class ListScheduledEventsQueryDto {
  @IsOptional()
  @IsUUID()
  conversationId?: string;

  @IsOptional()
  @IsUUID()
  workflowId?: string;

  @IsOptional()
  @IsEnum(ScheduledEventStatus)
  status?: ScheduledEventStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  take?: number;
}

export class AdminListScheduledEventsQueryDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsOptional()
  @IsUUID()
  workflowId?: string;

  @IsOptional()
  @IsEnum(ScheduledEventLevel)
  level?: ScheduledEventLevel;

  @IsOptional()
  @IsEnum(ScheduledEventStatus)
  status?: ScheduledEventStatus;

  @IsOptional()
  @IsString()
  action?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  take?: number;
}

/**
 * Plantilla de eventos por canal de la tool de un workflow. `null` la quita. Solo WhatsApp tiene
 * plantillas hoy; `messenger` queda reservado para las plantillas de utilidad.
 */
export class SetEventTemplatesDto {
  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsUUID()
  whatsapp?: string | null;

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsUUID()
  messenger?: string | null;
}

/** Nuevo horario de un evento de plataforma (cron de 5 campos y zona IANA). */
export class UpdatePlatformEventScheduleDto {
  @IsOptional()
  @IsString()
  recurrence?: string;

  @IsOptional()
  @IsString()
  timezone?: string;
}
