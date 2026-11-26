import { IsBoolean } from 'class-validator';

/** Pausar o reanudar un bot. Estricto: sin esto, cualquier valor del body se guardaba tal cual. */
export class SetTelegramActiveDto {
  @IsBoolean()
  isActive: boolean;
}
