import { Inject, Injectable } from '@nestjs/common';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Secret, TOTP } from 'otpauth';
import { Logger } from 'winston';
import { PrismaService } from '@/platform/database/prisma.service';
import {
  ENCRYPTED_PREFIX,
  SecretFieldsCipher,
} from '@/automation/tools/core/secret-fields-cipher.service';
import {
  BACKUP_CODE_COUNT,
  TOTP_ISSUER,
  TOTP_PERIOD,
  TOTP_SECRET_BYTES,
  TOTP_WINDOW,
} from './two-factor.constants';
import { BackupCodeUtil } from './utils/backup-code.util';

/** Lo que necesita el front para dar de alta el 2FA en su app autenticadora. */
/**
 * Campo con que se ata el ciphertext (AAD de KMS) junto con el id del usuario. Es el mismo para
 * `twoFactorPendingSecret` y `twoFactorSecret` a propósito: los dos guardan la semilla TOTP del
 * mismo usuario, y así el alta puede promover uno al otro sin descifrar y volver a cifrar.
 */
const SECRET_AAD_FIELD = 'twoFactorSecret';

export interface TwoFactorSetup {
  /** URL `otpauth://` que se codifica en el QR. */
  otpauthUrl: string;
  /** El mismo secreto en base32, para quien no pueda escanear el QR. */
  base32Secret: string;
}

/**
 * Dueño único de la verificación del segundo factor.
 *
 * Todos los flujos que piden un código 2FA (login, cambio de contraseña, salir
 * de la organización, borrarla, desactivar 2FA) pasan por `verifySecondFactor`,
 * de modo que la política —ventana de tolerancia, anti-replay y aceptación de
 * códigos de respaldo— vive en un solo sitio.
 */
@Injectable()
export class TwoFactorService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
    private readonly cipher: SecretFieldsCipher,
  ) {}

  /**
   * Cifra la semilla TOTP con KMS para guardarla en `twoFactorSecret` o
   * `twoFactorPendingSecret`.
   *
   * Con la semilla en claro, una copia de la base bastaba para generar códigos válidos de
   * cualquier usuario: el segundo factor dejaba de serlo. El ciphertext queda atado al usuario
   * (AAD), así que copiarlo a otra fila no descifra.
   */
  async sealSecret(userId: string, base32Secret: string): Promise<string> {
    const sealed = await this.cipher.encryptFields(
      { [SECRET_AAD_FIELD]: base32Secret },
      [SECRET_AAD_FIELD],
      this.aadContext(userId),
    );
    return sealed[SECRET_AAD_FIELD];
  }

  /**
   * La semilla en claro a partir de lo guardado. Un valor sin el prefijo `kms:v1:` es de antes
   * del cifrado y se devuelve tal cual; `verifySecondFactor` lo vuelve a guardar cifrado.
   * Si KMS falla, lanza: no se valida un código contra un secreto vacío.
   */
  async openSecret(userId: string, stored: string): Promise<string> {
    const opened = await this.cipher.decryptFields(
      { [SECRET_AAD_FIELD]: stored },
      [SECRET_AAD_FIELD],
      this.aadContext(userId),
    );
    return opened[SECRET_AAD_FIELD];
  }

  /**
   * Un secreto guardado antes del cifrado se cifra con el primer código válido: así se migra
   * solo, sin un script que necesite acceso a KMS y a la base a la vez.
   *
   * Es de mejor esfuerzo: si KMS falla, el código ya era válido y el usuario entra igual; el
   * secreto queda en claro y se reintenta en su siguiente login. Bloquear la entrada por no
   * poder migrar sería peor que dejarlo un turno más como estaba.
   */
  private async migrateLegacySecret(
    userId: string,
    stored: string,
    secret: string,
  ): Promise<{ twoFactorSecret?: string }> {
    if (stored.startsWith(ENCRYPTED_PREFIX)) return {};
    try {
      return { twoFactorSecret: await this.sealSecret(userId, secret) };
    } catch (error) {
      this.logger.warn(`2FA: no se pudo cifrar el secreto heredado de userId=${userId}`, {
        error: error instanceof Error ? error.message : String(error),
      });
      return {};
    }
  }

  private aadContext(userId: string): string {
    return `user:${userId}`;
  }

  /**
   * Genera un secreto nuevo y la URL `otpauth://` correspondiente.
   *
   * No persiste nada: quien llama decide dónde guardarlo.
   *
   * @param email - Email del usuario; se usa como etiqueta visible en la app autenticadora
   */
  generateSetup(email: string): TwoFactorSetup {
    const secret = new Secret({ size: TOTP_SECRET_BYTES });
    const totp = new TOTP({
      issuer: TOTP_ISSUER,
      label: email,
      period: TOTP_PERIOD,
      secret,
    });

    return { otpauthUrl: totp.toString(), base32Secret: secret.base32 };
  }

  /**
   * Verifica un código TOTP contra un secreto.
   *
   * @returns El delta respecto al paso actual (0 = paso en curso, ±1 = adyacente),
   *   o `null` si el código no es válido.
   */
  verifyTotp(base32Secret: string, code: string): number | null {
    const normalized = code.replace(/\s/g, '');
    if (!/^\d{6}$/.test(normalized)) {
      return null;
    }

    let totp: TOTP;
    try {
      totp = new TOTP({
        period: TOTP_PERIOD,
        secret: Secret.fromBase32(base32Secret.replace(/\s/g, '').toUpperCase()),
      });
    } catch {
      // Secreto corrupto o con un formato que no es base32: no es un código válido,
      // pero tampoco un error del servidor.
      return null;
    }

    return totp.validate({ token: normalized, window: TOTP_WINDOW });
  }

  /**
   * Punto de entrada único para validar el segundo factor de un usuario.
   *
   * Acepta tanto un código TOTP como uno de respaldo: quien perdió el teléfono
   * necesita poder completar exactamente las mismas acciones.
   *
   * @param userId - Usuario que presenta el código
   * @param code - Código de 6 dígitos de la app autenticadora, o uno de respaldo
   */
  async verifySecondFactor(userId: string, code: string): Promise<boolean> {
    if (!code) {
      return false;
    }

    // Un código de respaldo tiene 10 caracteres; uno TOTP, 6 dígitos. La forma
    // basta para decidir sin tocar la base de datos.
    if (BackupCodeUtil.looksLikeBackupCode(code)) {
      return this.consumeBackupCode(userId, code);
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { twoFactorSecret: true, twoFactorLastUsedStep: true },
    });

    if (!user?.twoFactorSecret) {
      return false;
    }

    const secret = await this.openSecret(userId, user.twoFactorSecret);
    const delta = this.verifyTotp(secret, code);
    if (delta === null) {
      this.logger.warn(`2FA: código TOTP inválido para userId=${userId}`);
      return false;
    }

    // Anti-replay: el mismo código sirve durante los 30s de su paso (más la
    // ventana de tolerancia). Sin esto, quien lo intercepte puede reutilizarlo.
    const step = Math.floor(Date.now() / 1000 / TOTP_PERIOD) + delta;
    if (user.twoFactorLastUsedStep !== null && step <= user.twoFactorLastUsedStep) {
      this.logger.warn(`2FA: código TOTP reutilizado para userId=${userId}`);
      return false;
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        twoFactorLastUsedStep: step,
        ...(await this.migrateLegacySecret(userId, user.twoFactorSecret, secret)),
      },
    });

    return true;
  }

  /**
   * Sustituye los códigos de respaldo del usuario por un juego nuevo.
   *
   * Devuelve los códigos en claro y es la **única** oportunidad de verlos: en la
   * base de datos solo queda su hash.
   */
  async generateBackupCodes(userId: string): Promise<string[]> {
    const codes = Array.from({ length: BACKUP_CODE_COUNT }, () => BackupCodeUtil.generate());

    await this.prisma.$transaction([
      this.prisma.userBackupCode.deleteMany({ where: { userId } }),
      this.prisma.userBackupCode.createMany({
        data: codes.map((code) => ({ userId, codeHash: BackupCodeUtil.hash(code) })),
      }),
    ]);

    this.logger.info(`2FA: ${codes.length} códigos de respaldo emitidos para userId=${userId}`);

    return codes;
  }

  /**
   * Gasta un código de respaldo si existe y no se había usado.
   *
   * El `updateMany` condicionado a `usedAt: null` hace el chequeo y la marca en
   * una sola sentencia, así que dos peticiones simultáneas con el mismo código
   * no pueden gastarlo dos veces.
   */
  async consumeBackupCode(userId: string, code: string): Promise<boolean> {
    const { count } = await this.prisma.userBackupCode.updateMany({
      where: { userId, codeHash: BackupCodeUtil.hash(code), usedAt: null },
      data: { usedAt: new Date() },
    });

    if (count === 0) {
      this.logger.warn(`2FA: código de respaldo inválido o ya usado para userId=${userId}`);
      return false;
    }

    const remaining = await this.countRemainingBackupCodes(userId);
    this.logger.info(`2FA: código de respaldo consumido por userId=${userId}, quedan ${remaining}`);

    return true;
  }

  /** Cuántos códigos de respaldo le quedan sin usar al usuario. */
  countRemainingBackupCodes(userId: string): Promise<number> {
    return this.prisma.userBackupCode.count({ where: { userId, usedAt: null } });
  }

  /** Invalida todos los códigos de respaldo del usuario (al desactivar el 2FA). */
  async deleteBackupCodes(userId: string): Promise<void> {
    await this.prisma.userBackupCode.deleteMany({ where: { userId } });
  }
}
