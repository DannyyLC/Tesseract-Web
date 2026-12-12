import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  TEMPLATE_DRAFT_CATEGORIES,
  TEMPLATE_DRAFT_HEADER_FORMATS,
  TEMPLATE_DRAFT_LIMITS,
  TemplateDraftButton,
  TemplateDraftCategory,
  TemplateDraftHeaderFormat,
  WhatsAppTemplateDraft,
} from '@tesseract/types';

/**
 * Forma del borrador de una plantilla por crear en la WABA. Aquí solo se revisan tipos y tamaños
 * máximos: las reglas de Meta (placeholders, botones, longitudes) las aplica `validateTemplateDraft`
 * en el servicio, la misma función que usa el panel.
 */
export class TemplateDraftVariableDto {
  @IsString()
  @MaxLength(100)
  name: string;

  @IsString()
  @MaxLength(TEMPLATE_DRAFT_LIMITS.body)
  example: string;
}

export class TemplateDraftButtonDto {
  @IsIn(['QUICK_REPLY', 'URL', 'PHONE_NUMBER'])
  type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER';

  @IsString()
  @MaxLength(100)
  text: string;

  @ValidateIf((button: TemplateDraftButtonDto) => button.type === 'URL')
  @IsString()
  @MaxLength(TEMPLATE_DRAFT_LIMITS.url)
  url?: string;

  @ValidateIf((button: TemplateDraftButtonDto) => button.type === 'PHONE_NUMBER')
  @IsString()
  @MaxLength(32)
  phoneNumber?: string;
}

export class CreateRemoteTemplateDto {
  @IsString()
  @MaxLength(TEMPLATE_DRAFT_LIMITS.name)
  name: string;

  @IsString()
  @MaxLength(20)
  language: string;

  @IsIn(TEMPLATE_DRAFT_CATEGORIES)
  category: TemplateDraftCategory;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  displayName?: string;

  @IsOptional()
  @IsIn(TEMPLATE_DRAFT_HEADER_FORMATS)
  headerFormat?: TemplateDraftHeaderFormat;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  header?: string;

  /** La imagen subida con `PUT …/templates/header-image`. Solo con `headerFormat` `IMAGE`. */
  @IsOptional()
  @IsUUID()
  headerImageId?: string;

  @IsString()
  @MaxLength(TEMPLATE_DRAFT_LIMITS.body * 2)
  body: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  footer?: string;

  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => TemplateDraftVariableDto)
  variables: TemplateDraftVariableDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => TemplateDraftButtonDto)
  buttons?: TemplateDraftButtonDto[];
}

/** El DTO validado, como el borrador que esperan `validateTemplateDraft` y el servicio. */
export function toTemplateDraft(dto: CreateRemoteTemplateDto): WhatsAppTemplateDraft {
  const buttons = dto.buttons?.map((button): TemplateDraftButton => {
    if (button.type === 'URL') return { type: 'URL', text: button.text, url: button.url ?? '' };
    if (button.type === 'PHONE_NUMBER') {
      return { type: 'PHONE_NUMBER', text: button.text, phoneNumber: button.phoneNumber ?? '' };
    }
    return { type: 'QUICK_REPLY', text: button.text };
  });
  return {
    name: dto.name,
    language: dto.language,
    category: dto.category,
    displayName: dto.displayName,
    headerFormat: dto.headerFormat,
    header: dto.header,
    headerImageId: dto.headerImageId,
    body: dto.body,
    footer: dto.footer,
    variables: dto.variables.map(({ name, example }) => ({ name, example })),
    buttons,
  };
}

/** La imagen por defecto del header de una plantilla `IMAGE` (ya subida). */
export class SetTemplateHeaderImageDto {
  @IsUUID()
  imageId: string;
}
