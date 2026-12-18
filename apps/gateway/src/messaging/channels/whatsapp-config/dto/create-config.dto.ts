import { Transform } from 'class-transformer';
import { IsIn, IsNotEmpty, IsOptional, IsString, Matches, ValidateIf } from 'class-validator';
import { NormalizePhone } from '@/platform/common/utils/normalize-phone';
import { WHATSAPP_PROVIDERS, WhatsAppProvider } from '../transporters/wb-transporter.interface';

/**
 * Alta desde el super admin, la única alta manual que queda: el cliente da de alta sus números por
 * Embedded Signup. Solo aquí se elige el proveedor y se cargan las credenciales, así que un tenant
 * no puede darse de alta un número de Meta ni escribir en `sessionData`.
 *
 * Para `meta` los tres campos son obligatorios y terminan en `WhatsAppConfig.sessionData`
 * (`phoneNumberId`, `appSecret`, `accessToken`): es de donde los leen `MetaTransporter` y
 * `MetaPayloadConsumer`. Para `ycloud` no aplican y se ignoran.
 */
export class CreateAdminConfigDto {
  /**
   * Obligatorio: un número nace ligado a un workflow. Ver el comentario en
   * `UpdateWhatsappConfigDto.workflowId` para la reasignación/desasignación posterior, que sí
   * sigue siendo opcional.
   */
  @IsNotEmpty()
  @IsString()
  workflowId: string;

  /**
   * Se guarda canónico (`+` y dígitos) para que el número tecleado a mano empate con el que manda
   * YCloud en el webhook. La columna es única entre números vivos, pero eso solo impide el
   * duplicado idéntico: sin normalizar, `+52 55 1234 5678` y `+525512345678` entran como dos
   * números distintos.
   */
  @IsNotEmpty()
  @IsString()
  @NormalizePhone()
  phoneNumber: string;

  @IsOptional()
  @IsString()
  displayName?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsIn(WHATSAPP_PROVIDERS)
  provider?: WhatsAppProvider;

  /**
   * WABA del número. Opcional: sin él el número funciona igual, pero no se pueden importar sus
   * plantillas. Los números de Embedded Signup lo traen solos.
   */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() || undefined : value))
  @IsString()
  @Matches(/^\d{5,25}$/, { message: 'wabaId must be the numeric WhatsApp Business Account ID' })
  wabaId?: string;

  @ValidateIf((o: CreateAdminConfigDto) => o.provider === 'meta')
  @IsNotEmpty()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  phoneNumberId?: string;

  @ValidateIf((o: CreateAdminConfigDto) => o.provider === 'meta')
  @IsNotEmpty()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  appSecret?: string;

  @ValidateIf((o: CreateAdminConfigDto) => o.provider === 'meta')
  @IsNotEmpty()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  accessToken?: string;
}
