import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Metadata del workflow. Va aparte del config para que guardar un prompt no toque
 * la categoría ni los límites, y para que el bloqueo optimista del config no se
 * dispare por un cambio de nombre.
 */
export class UpdateWorkflowMetaDto {
  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  @MinLength(3)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ enum: ['LIGHT', 'STANDARD', 'ADVANCED'] })
  @IsString()
  @IsOptional()
  @IsIn(['LIGHT', 'STANDARD', 'ADVANCED'])
  category?: 'LIGHT' | 'STANDARD' | 'ADVANCED';

  // 350000 = techo de ADVANCED en WORKFLOW_CATEGORIES (packages/types), la categoría con más
  // margen. El chequeo fino por categoría lo hace assertMaxTokensWithinCategory; este @Max
  // es solo la cota superior absoluta para que class-validator rechace valores absurdos.
  @ApiPropertyOptional()
  @IsInt()
  @IsOptional()
  @Min(1000)
  @Max(350000)
  maxHistoryTokens?: number;

  @ApiPropertyOptional()
  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  @ApiPropertyOptional()
  @IsBoolean()
  @IsOptional()
  isPaused?: boolean;

  @ApiPropertyOptional({
    description:
      'Workflow interno: oculto para el cliente, no gasta créditos ni cuenta en sus ' +
      'estadísticas. Apagarlo (false) es "publicar" el workflow para el cliente.',
  })
  @IsBoolean()
  @IsOptional()
  isInternal?: boolean;

  @ApiPropertyOptional()
  @IsInt()
  @IsOptional()
  @Min(30)
  @Max(3600)
  timeout?: number;

  @ApiPropertyOptional()
  @IsInt()
  @IsOptional()
  @Min(0)
  @Max(10)
  maxRetries?: number;

  /**
   * Horas sin mensajes tras las que el cierre obligatorio cierra la conversación. `null` usa el
   * valor de la organización o, si no tiene, el de la plataforma. El tope superior depende de
   * `CONVERSATION_INACTIVITY_MAX_HOURS` y lo revisa el servicio.
   */
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  inactivityHours?: number | null;
}
