import {
  IsString,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsBoolean,
  IsDateString,
  IsUUID,
  Min,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ModelTier } from '@tesseract/database';
import { LLM_PROVIDERS, type LlmProvider } from '@tesseract/types';
import { IsAllowedParams } from './allowed-params.validator';

/**
 * Las reglas que cruzan campos (precios de caché según el proveedor, tope de salida contra la
 * ventana) no van en decoradores: se validan en el servicio sobre la fila ya combinada, con
 * `llmModelCatalogProblems`, para que alta, edición y cambio de precio usen la misma regla.
 */
export class CreateLlmModelDto {
  @ApiProperty({
    description: 'Proveedor del modelo (debe tener conector en el motor)',
    example: 'openai',
    enum: LLM_PROVIDERS,
  })
  @IsIn(LLM_PROVIDERS)
  provider: LlmProvider;

  @ApiProperty({
    description: 'Nombre del modelo',
    example: 'gpt-6-luna',
  })
  @IsString()
  @MaxLength(100)
  modelName: string;

  @ApiProperty({
    description: 'Tier del modelo',
    enum: ModelTier,
    example: 'STANDARD',
  })
  @IsEnum(ModelTier)
  tier: ModelTier;

  @ApiPropertyOptional({
    description: 'ID de la categoría del modelo LLM (FK a llm_model_categories)',
    example: 'a1b2c3d4-...',
  })
  @IsUUID()
  @IsOptional()
  llmCategoryId?: string;

  @ApiProperty({
    description: 'Precio por 1M tokens de entrada en USD',
    example: 2.5,
  })
  @IsNumber()
  @Min(0)
  inputPricePer1m: number;

  @ApiProperty({
    description: 'Precio por 1M tokens de salida en USD',
    example: 10.0,
  })
  @IsNumber()
  @Min(0)
  outputPricePer1m: number;

  @ApiPropertyOptional({
    description:
      'Si el modelo tiene precio de caché de prompts. Con true, cacheReadPricePer1m es ' +
      'obligatorio (y cacheWritePricePer1m si el proveedor siempre cobra la escritura); con ' +
      'false, ambos van vacíos.',
    example: false,
    default: false,
  })
  @IsBoolean()
  @IsOptional()
  supportsPromptCache?: boolean;

  @ApiPropertyOptional({
    description: 'Precio por 1M tokens leídos de caché en USD',
    example: 0.01,
    nullable: true,
  })
  @IsNumber()
  @Min(0)
  @IsOptional()
  cacheReadPricePer1m?: number | null;

  @ApiPropertyOptional({
    description:
      'Precio por 1M tokens escritos en caché en USD. Obligatorio en Anthropic (TTL de 5 ' +
      'minutos); en OpenAI depende del modelo (gpt-5.6 en adelante la cobra). Vacío = no se cobra.',
    example: 0.125,
    nullable: true,
  })
  @IsNumber()
  @Min(0)
  @IsOptional()
  cacheWritePricePer1m?: number | null;

  @ApiProperty({
    description: 'Ventana de contexto máxima en tokens',
    example: 128000,
  })
  @IsNumber()
  @Min(1)
  contextWindow: number;

  @ApiProperty({
    description: 'Tokens recomendados para conversaciones',
    example: 100000,
  })
  @IsNumber()
  @Min(1)
  recommendedMaxTokens: number;

  @ApiProperty({
    description:
      'Tope de salida por llamada que acepta el proveedor. Default cuando el agente no define ' +
      'max_tokens. Si no se conoce, usar contextWindow. No puede superar contextWindow.',
    example: 128000,
  })
  @IsInt()
  @Min(1)
  maxOutputTokens: number;

  @ApiPropertyOptional({
    description:
      'Si el modelo acepta `temperature`. Los modelos de razonamiento (gpt-5+, Claude 5.5) ' +
      'rechazan valores distintos al default: con false, el validador de workflows no deja ' +
      'guardar un agente que la defina.',
    example: true,
    default: true,
  })
  @IsBoolean()
  @IsOptional()
  supportsTemperature?: boolean;

  @ApiPropertyOptional({
    description:
      'Parámetros extra que acepta el modelo en `model_params`, con sus valores permitidos ' +
      '(lista vacía = cualquier valor).',
    example: { reasoning_effort: ['none', 'low', 'medium', 'high'] },
    default: {},
  })
  @IsAllowedParams()
  @IsOptional()
  allowedParams?: Record<string, string[]>;

  @ApiPropertyOptional({
    description: 'Fecha desde la cual aplica este precio',
    example: '2025-01-01T00:00:00.000Z',
  })
  @IsDateString()
  @IsOptional()
  effectiveFrom?: string;

  @ApiPropertyOptional({
    description: 'Fecha hasta la cual aplica este precio (null = vigente)',
    example: null,
  })
  @IsDateString()
  @IsOptional()
  effectiveTo?: string;

  @ApiPropertyOptional({
    description: 'Si el modelo está activo',
    example: true,
    default: true,
  })
  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  @ApiPropertyOptional({
    description: 'Moneda del precio',
    example: 'USD',
    default: 'USD',
  })
  @IsString()
  @IsOptional()
  @MaxLength(3)
  currency?: string;

  @ApiPropertyOptional({
    description: 'Notas adicionales sobre el precio',
    example: 'Aumento de precios Q1 2025',
  })
  @IsString()
  @IsOptional()
  @MaxLength(500)
  notes?: string;
}
