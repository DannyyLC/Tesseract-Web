import { IsOptional, IsString } from 'class-validator';

/**
 * Edición de un bot ya dado de alta.
 *
 * Todo es opcional: la pantalla manda solo lo que cambió. `botToken` nunca sale del
 * backend (el formulario lo presenta vacío), así que una cadena vacía o ausente
 * significa "conserva el actual", no "bórralo"; si llega, se revalida contra `getMe`
 * igual que al crear, y `botUsername` se refresca con lo que Telegram responda.
 *
 * `workflowId` es tri-estado, igual que en WhatsApp/Messenger: ausente no lo toca,
 * `null` desasigna el workflow por defecto, string lo reasigna.
 */
export class UpdateTelegramConfigDto {
  @IsOptional()
  @IsString()
  displayName?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  workflowId?: string | null;

  @IsOptional()
  @IsString()
  botToken?: string;
}
