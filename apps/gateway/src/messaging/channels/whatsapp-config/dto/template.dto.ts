import { IsBoolean, IsObject, IsOptional, IsString, IsUrl, MaxLength } from 'class-validator';

export class CreateTemplateDto {
  @IsString()
  name: string;

  @IsOptional()
  @IsString()
  displayName?: string;

  @IsOptional()
  @IsString()
  language?: string;

  /**
   * Nombres de variables por componente, en orden posicional.
   * Ejemplo: { "body": ["nombre_paciente", "fecha_cita"], "header": [], "buttons": [] }
   */
  @IsOptional()
  @IsObject()
  variables?: { body?: string[]; header?: string[]; buttons?: string[] };

  /**
   * Texto del cuerpo tal como está aprobado en Meta, con {{1}}, {{2}}… Lo necesitan los eventos
   * programados: el agente lo lee para saber qué llena, y es lo que queda en el historial.
   */
  @IsOptional()
  @IsString()
  body?: string;
}

export class UpdateTemplateDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  displayName?: string;

  @IsOptional()
  @IsString()
  language?: string;

  @IsOptional()
  @IsObject()
  variables?: { body?: string[]; header?: string[]; buttons?: string[] };

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsString()
  body?: string;
}

export class SendTemplateDto {
  @IsString()
  to: string;

  @IsString()
  templateId: string;

  /**
   * Valores reales para cada variable del template, en orden posicional.
   * Ejemplo: { "body": ["Juan López", "mañana a las 10 AM"] }
   */
  @IsObject()
  variables: { body?: string[]; header?: string[]; buttons?: string[] };

  /**
   * Solo plantillas con header `IMAGE`: la imagen de este envío, en lugar de la guardada. Meta la
   * descarga al entregar el mensaje, así que tiene que ser pública (o firmada) y seguir viva.
   */
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(2000)
  headerImageUrl?: string;
}
