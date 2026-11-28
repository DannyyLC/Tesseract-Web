import { IsBoolean, IsNumber, IsOptional, IsString, Min, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Cambio de precio versionado: cierra la fila de precio vigente y crea una
 * nueva fila activa. Los demás atributos del modelo (provider, modelName,
 * tier, contextWindow, etc.) se copian de la fila anterior.
 *
 * La caché es parte del precio, así que se manda completa en cada cambio: no se copia de la
 * fila anterior, para que un precio de entrada nuevo nunca conviva sin querer con un precio de
 * caché viejo. Las reglas son las de `llmModelCatalogProblems`.
 */
export class SupersedePricingDto {
  @ApiProperty({
    description: 'Nuevo precio por 1M tokens de entrada en USD',
    example: 3.0,
  })
  @IsNumber()
  @Min(0)
  inputPricePer1m: number;

  @ApiProperty({
    description: 'Nuevo precio por 1M tokens de salida en USD',
    example: 12.0,
  })
  @IsNumber()
  @Min(0)
  outputPricePer1m: number;

  @ApiProperty({
    description: 'Si la nueva versión tiene precio de caché de prompts',
    example: false,
  })
  @IsBoolean()
  supportsPromptCache: boolean;

  @ApiPropertyOptional({
    description: 'Nuevo precio por 1M tokens leídos de caché en USD',
    example: 0.3,
    nullable: true,
  })
  @IsNumber()
  @Min(0)
  @IsOptional()
  cacheReadPricePer1m?: number | null;

  @ApiPropertyOptional({
    description:
      'Nuevo precio por 1M tokens escritos en caché en USD (solo si el proveedor la cobra)',
    example: 3.75,
    nullable: true,
  })
  @IsNumber()
  @Min(0)
  @IsOptional()
  cacheWritePricePer1m?: number | null;

  @ApiPropertyOptional({
    description: 'Notas sobre el cambio de precio',
    example: 'Ajuste de precios Q3 2026',
  })
  @IsString()
  @IsOptional()
  @MaxLength(500)
  notes?: string;
}
