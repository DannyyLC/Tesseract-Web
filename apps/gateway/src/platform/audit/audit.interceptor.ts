import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@tesseract/database';
import type { Request, Response } from 'express';
import { Observable, catchError, throwError } from 'rxjs';
import { AuditTarget, deriveAdminTarget, isAdminRoute } from './audit-route';
import { AUDIT_METADATA_KEY, SKIP_AUDIT_METADATA_KEY } from './audit.decorator';
import { AuditActor, AuditService } from './audit.service';

/**
 * Registra en la bitácora las rutas marcadas con `@Audit()` y, solas, todas las de `/admin`
 * que llama un super admin.
 *
 * Corre después de los guards, así que `req.user` ya está. El evento se escribe cuando la
 * respuesta se cierra: es el único momento en que el código de estado es el definitivo,
 * tanto si el handler respondió a mano (login) como si un filtro de excepciones lo convirtió en
 * error. No espera a la escritura ni la deja fallar la petición.
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly auditService: AuditService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();

    const request = context.switchToHttp().getRequest<Request & { user?: AuditActor }>();
    const response = context.switchToHttp().getResponse<Response>();
    const target = this.resolveTarget(context, request);
    if (!target) return next.handle();

    const startedAt = Date.now();
    let errorMessage: string | undefined;
    const sentStatus = this.captureSentStatus(response);

    // `close` y no `finish`: si el cliente corta (p. ej. un stream), `finish` nunca llega y el
    // acceso se perdería. `close` siempre se dispara; `writableFinished` dice si se completó.
    response.once('close', () => {
      void this.auditService.record({
        target,
        method: request.method,
        endpoint: this.routePattern(request),
        params: (request.params ?? {}) as Record<string, string | undefined>,
        query: request.query ?? {},
        body: request.body,
        actor: request.user,
        statusCode: sentStatus() ?? response.statusCode,
        errorMessage:
          errorMessage ?? (response.writableFinished ? undefined : 'Conexión cerrada antes de terminar'),
        durationMs: Date.now() - startedAt,
        ipAddress: request.ip,
        userAgent: request.get('user-agent') ?? undefined,
      });
    });

    return next.handle().pipe(
      catchError((error: unknown) => {
        errorMessage =
          error instanceof HttpException || error instanceof Error ? error.message : undefined;
        return throwError(() => error);
      }),
    );
  }

  private resolveTarget(
    context: ExecutionContext,
    request: Request & { user?: AuditActor },
  ): AuditTarget | null {
    const targets = [context.getHandler(), context.getClass()];
    const explicit = this.reflector.getAllAndOverride<AuditTarget | undefined>(
      AUDIT_METADATA_KEY,
      targets,
    );
    if (explicit) return explicit;

    if (this.reflector.getAllAndOverride<boolean>(SKIP_AUDIT_METADATA_KEY, targets)) return null;

    // El registro automático es para el equipo: qué vio o tocó un super admin de datos ajenos.
    const isSuperAdmin = request.user?.role?.toUpperCase() === UserRole.SUPER_ADMIN;
    const pattern = this.routePattern(request);
    if (!isSuperAdmin || !isAdminRoute(pattern)) return null;
    return deriveAdminTarget(request.method, pattern);
  }

  /**
   * El código que de verdad recibió el cliente: el de cuando se escribieron las cabeceras.
   *
   * `response.statusCode` al cerrar no basta: si un handler responde a mano y además devuelve algo
   * (`return response.send(...)` con `passthrough`), Nest intenta responder otra vez, falla con
   * "Cannot set headers after they are sent" y su filtro deja `statusCode = 500` sobre una
   * respuesta que ya salió como 400. La bitácora registraría un error que el cliente nunca vio.
   */
  private captureSentStatus(response: Response): () => number | undefined {
    let status: number | undefined;
    const writeHead = response.writeHead.bind(response) as (...args: unknown[]) => Response;
    response.writeHead = ((...args: unknown[]) => {
      status ??= typeof args[0] === 'number' ? args[0] : undefined;
      return writeHead(...args);
    }) as Response['writeHead'];
    return () => status;
  }

  /** La plantilla de la ruta (`/api/admin/conversations/:id`), nunca la URL con valores. */
  private routePattern(request: Request): string {
    const route = request.route as { path?: unknown } | undefined;
    return typeof route?.path === 'string' ? route.path : '';
  }
}
