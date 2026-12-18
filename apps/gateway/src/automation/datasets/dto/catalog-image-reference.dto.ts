import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/**
 * Cómo nombra el agente una imagen de catálogo: la fila y la columna. Nunca una URL ni el catálogo,
 * que se deduce de la fila. Ver `DatasetImagesService.resolveReference`.
 */
export class CatalogImageReferenceDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  recordId: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  field: string;
}
