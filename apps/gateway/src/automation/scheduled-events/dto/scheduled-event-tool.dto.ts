import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { CatalogImageReferenceDto } from '@/automation/datasets/dto/catalog-image-reference.dto';

/**
 * Cuándo debe dispararse un evento: en N minutos, o a una hora local "AAAA-MM-DD HH:MM" de la
 * zona del workflow. Si vienen los dos, gana `inMinutes`.
 */
export class EventWhenDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  inMinutes?: number;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  localDateTime?: string;
}

/** Lo que manda la tool `crear_evento` del agente. */
export class CreateToolEventDto extends EventWhenDto {
  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsInt()
  toleranceMinutes?: number;
}

/** Lo que manda la tool `editar_evento` del agente. Todo opcional. */
export class UpdateToolEventDto extends EventWhenDto {
  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsInt()
  toleranceMinutes?: number;
}

/** Lo que manda `responder_evento`: la única salida de un turno de evento. */
export class RespondToolEventDto {
  @IsBoolean()
  send: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(4096)
  text?: string;

  @IsOptional()
  @IsObject()
  fields?: Record<string, string>;

  /** Imagen de un catálogo: el header de la plantilla o, con la ventana abierta, tras el texto. */
  @IsOptional()
  @ValidateNested()
  @Type(() => CatalogImageReferenceDto)
  image?: CatalogImageReferenceDto;
}
