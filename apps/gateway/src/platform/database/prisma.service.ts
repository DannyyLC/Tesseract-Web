import {
  INestApplication,
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { PrismaClient, Prisma, User } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

/**
 * Columnas de `User` que ninguna consulta devuelve salvo que las pida: el hash de la contraseña,
 * el segundo factor y los tokens de un solo uso. Sin esto, devolver un usuario desde un
 * controlador los mandaba al navegador. Quien los necesite para verificar usa
 * `omit: { <campo>: false }` en esa consulta, y no devuelve ese objeto.
 */
export const GLOBAL_OMIT = {
  user: {
    password: true,
    googleId: true,
    emailVerificationToken: true,
    emailVerificationTokenExpires: true,
    passwordResetToken: true,
    passwordResetExpires: true,
    twoFactorSecret: true,
    twoFactorPendingSecret: true,
    twoFactorLastUsedStep: true,
  },
} satisfies Prisma.GlobalOmitConfig;

/** El usuario como sale de la base: sin las columnas de `GLOBAL_OMIT`. */
export type SafeUser = Omit<User, keyof typeof GLOBAL_OMIT.user>;

@Injectable()
export class PrismaService
  extends PrismaClient<Prisma.PrismaClientOptions & { omit: typeof GLOBAL_OMIT }>
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    const pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      // Default de `pg` (10) es fácil de agotar en Cloud Run con concurrency
      // alta y múltiples transacciones interactivas simultáneas por request.
      max: Number(process.env.DATABASE_POOL_MAX ?? 20),
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    });
    super({
      adapter: new PrismaPg(pool),
      omit: GLOBAL_OMIT,
      log: [
        { emit: 'event', level: 'query' },
        { emit: 'event', level: 'error' },
        { emit: 'event', level: 'warn' },
      ],
      errorFormat: process.env.NODE_ENV === 'development' ? 'pretty' : 'minimal',
    });
    // Configurar listeners para logging
    this.setupLogging();
  }

  /**
   * Configura los event listeners para logging de queries y errores
   */
  private setupLogging() {
    if (process.env.NODE_ENV === 'development') {
      this.$on('query' as never, (e: Prisma.QueryEvent) => {
        this.logger.debug(`Query: ${e.query}`);
        this.logger.debug(`Duration: ${e.duration}ms`);
      });
    }

    this.$on('error' as never, (e: Prisma.LogEvent) => {
      this.logger.error('Prisma Error:', e.message);
    });

    this.$on('warn' as never, (e: Prisma.LogEvent) => {
      this.logger.warn('Prisma Warning:', e.message);
    });
  }

  /**
   * Se ejecuta cuando NestJS inicia
   * Intenta conectar con retry logic
   */
  async onModuleInit() {
    const maxRetries = 5;
    const retryDelay = 3000;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        await this.$connect();
        this.logger.log('Conectado a PostgreSQL exitosamente');

        // Verificar la salud de la conexión
        await this.healthCheck();
        return;
      } catch (error) {
        this.logger.error(
          `Error al conectar a PostgreSQL (intento ${attempt}/${maxRetries})`,
          error instanceof Error ? error.message : error,
        );

        if (attempt === maxRetries) {
          this.logger.error('No se pudo conectar a la base de datos después de múltiples intentos');
          throw error;
        }

        this.logger.log(`Reintentando en ${retryDelay / 1000} segundos...`);
        await new Promise((resolve) => setTimeout(resolve, retryDelay));
      }
    }
  }

  /**
   * Se ejecuta cuando NestJS se cierra
   * Limpia las conexiones activas
   */
  async onModuleDestroy() {
    try {
      await this.$disconnect();
      this.logger.log('Desconectado de PostgreSQL');
    } catch (error) {
      this.logger.error('Error al desconectar de PostgreSQL', error);
    }
  }

  /**
   * Verifica la salud de la conexión a la base de datos
   * Útil para health checks y monitoring
   */
  async healthCheck(): Promise<boolean> {
    try {
      await this.$queryRaw`SELECT 1`;
      return true;
    } catch (error) {
      this.logger.error('Health check falló:', error);
      return false;
    }
  }

  /**
   * Ejecuta una operación con reintentos automáticos
   * Útil para operaciones críticas que pueden fallar temporalmente
   */
  async withRetry<T>(operation: () => Promise<T>, maxRetries = 3, delayMs = 1000): Promise<T> {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        return await operation();
      } catch (error) {
        if (attempt === maxRetries) {
          throw error;
        }

        this.logger.warn(`Operación falló (intento ${attempt}/${maxRetries}), reintentando...`);
        await new Promise((resolve) => setTimeout(resolve, delayMs * attempt));
      }
    }
    throw new Error('Operación falló después de múltiples reintentos');
  }

  /**
   * Habilita los shutdown hooks para cerrar la conexión correctamente
   * cuando la aplicación recibe señales del sistema (SIGINT, SIGTERM)
   */
  enableShutdownHooks(app: INestApplication) {
    this.$on('beforeExit' as never, () => {
      app.close().catch((error: Error) => {
        this.logger.error('Error during shutdown:', error);
      });
    });
  }
}
