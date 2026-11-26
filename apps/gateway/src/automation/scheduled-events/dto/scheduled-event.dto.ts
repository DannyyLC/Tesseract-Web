import { Type } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { ScheduledEventLevel, ScheduledEventStatus } from '@tesseract/database';

/** Alta desde el panel: un evento en una conversación. La fecha va en ISO 8601 (UTC o con zona). */
export class CreateScheduledEventDto {
  @IsUUID()
  conversationId: string;

  @IsDateString()
  dueAt: string;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsInt()
  toleranceMinutes?: number;
}

export class UpdateScheduledEventDto {
  @IsOptional()
  @IsDateString()
  dueAt?: string;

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
