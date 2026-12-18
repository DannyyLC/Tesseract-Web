import { Type } from 'class-transformer';
import { IsOptional, IsUUID, ValidateNested } from 'class-validator';
import { CatalogImageReferenceDto } from '@/automation/datasets/dto/catalog-image-reference.dto';

/** Lo que manda la tool `send_bulk_whatsapp` para obtener la imagen del header de una plantilla. */
export class TemplateHeaderImageDto {
  @IsUUID()
  templateId: string;

  /** Sin ella, se usa la imagen predeterminada de la plantilla. */
  @IsOptional()
  @ValidateNested()
  @Type(() => CatalogImageReferenceDto)
  image?: CatalogImageReferenceDto;
}
