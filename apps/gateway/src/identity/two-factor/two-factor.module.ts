import { Module } from '@nestjs/common';
import { KmsService } from '@/automation/tools/core/kms.service';
import { SecretFieldsCipher } from '@/automation/tools/core/secret-fields-cipher.service';
import { TwoFactorService } from './two-factor.service';

/**
 * Agrupa toda la lógica de segundo factor (TOTP y códigos de respaldo).
 *
 * No importa nada: PrismaService llega por el DatabaseModule global. Mantenerlo
 * sin dependencias es lo que permite que AuthModule, UsersModule y
 * OrganizationsModule lo importen sin crear ciclos. Por lo mismo declara aquí su
 * propio KmsService/SecretFieldsCipher (sin estado compartido que importe) en vez de
 * importar ToolsModule, que arrastra medio gateway.
 */
@Module({
  providers: [TwoFactorService, KmsService, SecretFieldsCipher],
  exports: [TwoFactorService],
})
export class TwoFactorModule {}
