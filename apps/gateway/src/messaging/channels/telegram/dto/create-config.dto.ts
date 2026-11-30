import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class CreateTelegramConfigDto {
  /**
   * Opcional, igual que en WhatsApp: la página de Canales puede dar de alta el bot sin
   * asignarlo todavía a un workflow.
   */
  @IsOptional()
  @IsString()
  workflowId?: string;

  /**
   * Token del bot, emitido por @BotFather. Se valida contra `getMe` antes de guardarse
   * (prueba de que el token es válido) y se cifra; nunca se devuelve.
   */
  @IsNotEmpty()
  @IsString()
  botToken: string;

  @IsOptional()
  @IsString()
  displayName?: string;

  /** Nota interna del equipo. No la ve Telegram ni influye en el canal. */
  @IsOptional()
  @IsString()
  description?: string;
}
