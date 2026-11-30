import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { AuditActorScope, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '@tesseract/types';

export class ListAuditLogsQueryDto {
  @ApiPropertyOptional({ description: 'Organización afectada' })
  @IsOptional()
  @IsString()
  organizationId?: string;

  @ApiPropertyOptional({ enum: AuditActorScope, description: 'Equipo de super admin o usuarios' })
  @IsOptional()
  @IsEnum(AuditActorScope)
  scope?: AuditActorScope;

  @ApiPropertyOptional({ enum: ['success', 'failure'] })
  @IsOptional()
  @IsIn(['success', 'failure'])
  result?: 'success' | 'failure';

  @ApiPropertyOptional({ description: 'Correo o nombre de quien actuó, acción, recurso o id exacto' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;

  @ApiPropertyOptional({ description: 'Desde (ISO 8601)' })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({ description: 'Hasta (ISO 8601)' })
  @IsOptional()
  @IsISO8601()
  to?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: DEFAULT_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;
}

/**
 * Filtros de la bitácora de una organización. Sin `organizationId` a propósito: lo pone el
 * controlador desde la sesión. Con `forbidNonWhitelisted`, mandarlo responde 400 en vez de
 * ignorarse en silencio.
 */
export class ListOrganizationAuditLogsQueryDto extends OmitType(ListAuditLogsQueryDto, [
  'organizationId',
] as const) {
  @ApiPropertyOptional({ description: 'Solo la actividad de este miembro' })
  @IsOptional()
  @IsUUID()
  userId?: string;
}
