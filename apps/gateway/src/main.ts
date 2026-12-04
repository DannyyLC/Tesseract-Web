import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { validateEnv } from './platform/config/env-validation';
import { Logger, ValidationPipe } from '@nestjs/common';
import { WINSTON_MODULE_NEST_PROVIDER } from 'nest-winston';
import { GlobalExceptionFilter, validationExceptionFactory } from './platform/common/exceptions';
import cookieParser from 'cookie-parser';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { DATASET_IMAGE_UPLOAD_MAX_BYTES } from '@tesseract/types';

async function bootstrap() {
  validateEnv();
  try {
    // `bufferLogs` retiene los logs de arranque del propio Nest hasta que se instala
    // el logger de abajo. Sin esto, todo lo que Nest emite antes de `useLogger` sale
    // por su ConsoleLogger: texto multilínea y sin `severity`, que es justo lo que
    // Cloud Logging no sabe clasificar.
    const app = await NestFactory.create<NestExpressApplication>(AppModule, {
      rawBody: true,
      bufferLogs: true,
    });

    // Winston está configurado en AppModule, pero `WinstonModule.forRoot()` solo lo
    // deja disponible por inyección: el `Logger` de @nestjs/common sigue colgando del
    // ConsoleLogger de Nest hasta que se hace este reemplazo. Sin esta línea, todo lo
    // que loguean los servicios con `new Logger(X.name)` —incluido el filtro global de
    // excepciones— sale sin `severity` y no se puede filtrar como ERROR en Cloud Run.
    // Va antes de `useGlobalFilters` para que el filtro nazca ya con el logger bueno.
    app.useLogger(app.get(WINSTON_MODULE_NEST_PROVIDER));

    // Cloud Run coloca un proxy delante del contenedor. Confiamos en 1 salto para
    // que Express lea la IP real del cliente desde X-Forwarded-For (req.ip). Sin esto,
    // el ThrottlerGuard agrupa a todos los usuarios bajo la IP interna del proxy y
    // dispara 429 prematuros. Usamos 1 (no `true`) para no permitir spoofing de IP.
    app.set('trust proxy', 1);

    // El default de Express son 100 KB, y el `config` de un workflow real ronda los
    // 300 KB (los system prompts de cada agente son lo que pesa). Sin esto, guardar
    // desde el editor de super admin devuelve 413.
    app.useBodyParser('json', { limit: '5mb' });

    // El dictado del chat sube el audio como cuerpo binario, sin multipart ni
    // almacenamiento: se transcribe al vuelo y se descarta. Este tope es solo la
    // barrera de contención; el límite que cuenta es el `maxSeconds` de la política
    // del workflow, que se comprueba en el handler.
    app.useBodyParser('raw', { type: 'audio/*', limit: '25mb' });

    // Las imágenes de los catálogos también llegan como cuerpo binario, una por petición. El tope
    // corta la lectura en cuanto se pasa, así que un archivo enorme nunca ocupa más que esto en
    // memoria. El contenido se valida después por sus bytes, no por este tipo.
    app.useBodyParser('raw', {
      type: 'application/octet-stream',
      limit: DATASET_IMAGE_UPLOAD_MAX_BYTES,
    });

    // Security headers
    app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));

    // Middleware para parsear cookies
    app.use(cookieParser());

    // Configuración CORS para permitir cookies httpOnly desde el frontend
    app.enableCors({
      origin: process.env.FRONTEND_URL ?? 'http://localhost:3001', // URL del frontend
      credentials: true, // Permite envío de cookies
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-API-Key',
        'X-Admin-Key',
        'X-Locale',
        // Código 2FA con que se confirma una acción crítica (ver `@RequireSecondFactor`).
        'X-Second-Factor',
      ],
    });

    // Registro de Global exception filter
    app.useGlobalFilters(new GlobalExceptionFilter());

    // Prefijo global para todas las rutas
    app.setGlobalPrefix('api');

    // Validación automática de DTOs
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true, // Elimina propiedades no definidas en el DTO
        forbidNonWhitelisted: true, // Lanza error si hay propiedades extra
        transform: true, // Transforma tipos automáticamente
        // Sin esto, el mensaje de cada decorador (hardcodeado en español en unos DTOs,
        // en inglés por default en otros) llegaba tal cual al front. El front traduce
        // por `constraints` (ver validationExceptionFactory), nunca por texto libre.
        exceptionFactory: validationExceptionFactory,
      }),
    );

    if (process.env.NODE_ENV !== 'production') {
      const config = new DocumentBuilder()
        .setTitle('Tesseract API Gateway')
        .setDescription(
          'API Gateway para Tesseract, gestionando usuarios, organizaciones, créditos, facturación y más.',
        )
        .setVersion('1.0')
        .addBearerAuth(
          {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
            description: 'Ingrese su token JWT para autenticación',
          },
          'access-token',
        )
        .build();
      const document = SwaggerModule.createDocument(app, config);
      SwaggerModule.setup('api/docs', app, document);
    }

    const port = process.env.PORT ?? 3000;
    await app.listen(port);
    new Logger('Bootstrap').log(`Gateway corriendo en http://localhost:${port}/api`);
  } catch (error) {
    // A partir de aquí no se puede asumir que el logger exista: si `NestFactory.create`
    // falló, nunca se llegó a `useLogger`. `console.error` es lo único garantizado.
    // eslint-disable-next-line no-console -- ver comentario de arriba: no hay logger todavía.
    console.error('Error fatal al iniciar la aplicación:', error);
    process.exit(1);
  }
}

void bootstrap();
