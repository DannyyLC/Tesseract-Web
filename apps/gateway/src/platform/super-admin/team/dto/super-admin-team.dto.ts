import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';
import { NormalizeEmail } from '@/platform/common/utils/normalize-email';

/**
 * Contraseña mínima de un super admin. Más larga que la de un usuario normal (8): esta cuenta ve
 * los datos de todas las organizaciones.
 */
export const SUPER_ADMIN_MIN_PASSWORD_LENGTH = 12;

export class InviteSuperAdminDto {
  @ApiProperty()
  @IsEmail()
  @NormalizeEmail()
  email: string;

  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name: string;
}

export class PreviewSuperAdminInvitationDto {
  @ApiProperty({ description: 'Token del enlace de invitación' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  token: string;
}

export class AcceptSuperAdminInvitationDto extends PreviewSuperAdminInvitationDto {
  /**
   * El correo de la invitación, que el front ya conoce por la vista previa. El servicio exige que
   * coincida; además deja que la bitácora ligue el evento a la cuenta recién creada.
   */
  @ApiProperty()
  @IsEmail()
  @NormalizeEmail()
  email: string;

  @ApiProperty({ minLength: SUPER_ADMIN_MIN_PASSWORD_LENGTH })
  @IsString()
  @MinLength(SUPER_ADMIN_MIN_PASSWORD_LENGTH, {
    message: `La contraseña debe tener al menos ${SUPER_ADMIN_MIN_PASSWORD_LENGTH} caracteres`,
  })
  @MaxLength(128)
  password: string;
}
