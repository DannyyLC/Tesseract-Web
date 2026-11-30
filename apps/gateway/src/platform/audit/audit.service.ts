import { Injectable, Logger } from '@nestjs/common';
import { Prisma, UserRole } from '@tesseract/database';
import {
  AuditActorScope,
  AuditLogDto,
  AuditLogListResult,
  DEFAULT_PAGE_SIZE,
  OrganizationAuditActorKind,
  OrganizationAuditLogDto,
  OrganizationAuditLogListResult,
} from '@tesseract/types';
import { PrismaService } from '@/platform/database/prisma.service';
import { normalizeEmail } from '@/platform/common/utils/normalize-email';
import { AuditTarget, changedFieldNames, resolveAction, shortError } from './audit-route';
import {
  ListAuditLogsQueryDto,
  ListOrganizationAuditLogsQueryDto,
} from './dto/list-audit-logs-query.dto';

/** Quien actuó, tal como lo deja el JwtAuthGuard en `req.user`. */
export interface AuditActor {
  sub?: string;
  email?: string;
  name?: string;
  role?: string;
  organizationId?: string;
}

/** Una petición ya terminada, lista para registrarse. */
export interface AuditEvent {
  target: AuditTarget;
  method: string;
  endpoint: string;
  params: Record<string, string | undefined>;
  query: Record<string, unknown>;
  body: unknown;
  actor?: AuditActor;
  statusCode: number;
  errorMessage?: string;
  durationMs: number;
  ipAddress?: string;
  userAgent?: string;
}

type AuditLogWithOrganization = Prisma.AuditLogGetPayload<{
  include: { organization: { select: { name: true } } };
}>;

/** Cualquier actor que no sea del equipo de plataforma (incluye los eventos sin rol). */
const NOT_SUPER_ADMIN: Prisma.AuditLogWhereInput = {
  OR: [{ actorRole: null }, { actorRole: { not: UserRole.SUPER_ADMIN } }],
};

/**
 * Días que se conservan los eventos. Sin la variable la purga no borra nada: el plazo se decide
 * con fundamento legal (ver docs/todo.md), no por defecto en el código.
 */
const RETENTION_ENV = 'AUDIT_LOG_RETENTION_DAYS';

/** Correo con el que se registran las acciones que ejecuta la plataforma, sin usuario detrás. */
export const SYSTEM_ACTOR_EMAIL = 'sistema@tesseract.internal';

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Escribe un evento. Nunca lanza: la bitácora no debe tumbar ni frenar la petición que
   * registra, y el interceptor la llama después de responder. Un fallo queda en el log.
   */
  async record(event: AuditEvent): Promise<void> {
    try {
      const actor = await this.resolveActor(event);
      const organizationId = await this.resolveOrganization(event, actor);
      const changedFields = changedFieldNames(event.method, event.body);
      const resourceId = event.target.resourceIdParam
        ? event.params[event.target.resourceIdParam]
        : undefined;

      if (await this.isDuplicate(event, actor.userId, resourceId)) return;

      await this.prisma.auditLog.create({
        data: {
          userId: actor.userId ?? null,
          userEmail: actor.email,
          userName: actor.name,
          actorRole: actor.role ?? null,
          action: resolveAction(event.target, event.body),
          resource: event.target.resource,
          resourceId: resourceId ?? null,
          method: event.method.toUpperCase(),
          endpoint: event.endpoint,
          changes: changedFields.length ? { fields: changedFields } : Prisma.DbNull,
          ipAddress: event.ipAddress ?? '',
          userAgent: event.userAgent?.slice(0, 500) ?? null,
          statusCode: event.statusCode,
          success: event.statusCode < 400,
          errorMessage: shortError(event.errorMessage) ?? null,
          duration: Math.round(event.durationMs),
          organizationId,
        },
      });
    } catch (error) {
      this.logger.warn(
        `No se pudo registrar en la bitácora ${event.method} ${event.endpoint}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async list(query: ListAuditLogsQueryDto): Promise<AuditLogListResult> {
    const search = query.search?.trim();
    const where: Prisma.AuditLogWhereInput = {
      AND: [
        query.organizationId ? { organizationId: query.organizationId } : {},
        this.scopeFilter(query.scope),
        this.commonFilters(query),
        search
          ? {
              OR: [
                { userEmail: { contains: search, mode: 'insensitive' } },
                { userName: { contains: search, mode: 'insensitive' } },
                { action: { contains: search, mode: 'insensitive' } },
                { resource: { contains: search, mode: 'insensitive' } },
                { resourceId: search },
              ],
            }
          : {},
      ],
    };

    const { rows, total, page, limit } = await this.page(where, query);
    return { data: rows.map((row) => this.toDto(row)), meta: this.meta(total, page, limit) };
  }

  /** Si un evento igual del mismo usuario cae dentro de la ventana `dedupeMinutes`. */
  private async isDuplicate(
    event: AuditEvent,
    userId: string | undefined,
    resourceId: string | undefined,
  ): Promise<boolean> {
    const minutes = event.target.dedupeMinutes;
    // Sin usuario o sin recurso no hay con qué comparar: mejor registrar de más.
    if (!minutes || !userId || !resourceId || event.statusCode >= 400) return false;

    const recent = await this.prisma.auditLog.findFirst({
      where: {
        userId,
        action: event.target.action,
        resource: event.target.resource,
        resourceId,
        success: true,
        timestamp: { gte: new Date(Date.now() - minutes * 60 * 1000) },
      },
      select: { id: true },
    });
    return recent !== null;
  }

  /**
   * La bitácora de UNA organización, para sus OWNER y ADMIN. El `organizationId` sale siempre de
   * la sesión (lo pasa el controlador), nunca del request.
   *
   * Los accesos de soporte (super admin) aparecen, pero anonimizados: la organización tiene
   * derecho a saber que su encargado entró a sus datos, no a la identidad de la persona. Por lo
   * mismo la búsqueda por nombre o correo no mira esas filas: buscar "fractal" no debe delatar
   * el correo de nadie de soporte.
   */
  async listForOrganization(
    organizationId: string,
    query: ListOrganizationAuditLogsQueryDto,
  ): Promise<OrganizationAuditLogListResult> {
    const search = query.search?.trim();
    const where: Prisma.AuditLogWhereInput = {
      AND: [
        { organizationId },
        this.scopeFilter(query.scope),
        this.commonFilters(query),
        query.userId ? { userId: query.userId, ...NOT_SUPER_ADMIN } : {},
        search
          ? {
              OR: [
                {
                  AND: [
                    NOT_SUPER_ADMIN,
                    {
                      OR: [
                        { userEmail: { contains: search, mode: 'insensitive' } },
                        { userName: { contains: search, mode: 'insensitive' } },
                      ],
                    },
                  ],
                },
                { action: { contains: search, mode: 'insensitive' } },
                { resource: { contains: search, mode: 'insensitive' } },
              ],
            }
          : {},
      ],
    };

    const { rows, total, page, limit } = await this.page(where, query);
    return {
      data: rows.map((row) => this.toOrganizationDto(row)),
      meta: this.meta(total, page, limit),
    };
  }

  private scopeFilter(scope?: AuditActorScope): Prisma.AuditLogWhereInput {
    if (scope === AuditActorScope.SUPER_ADMIN) return { actorRole: UserRole.SUPER_ADMIN };
    if (scope === AuditActorScope.ORGANIZATION) return NOT_SUPER_ADMIN;
    return {};
  }

  private commonFilters(query: {
    result?: 'success' | 'failure';
    from?: string;
    to?: string;
  }): Prisma.AuditLogWhereInput {
    return {
      ...(query.result === 'success' && { success: true }),
      ...(query.result === 'failure' && { success: false }),
      ...((query.from || query.to) && {
        timestamp: {
          ...(query.from && { gte: new Date(query.from) }),
          ...(query.to && { lte: new Date(query.to) }),
        },
      }),
    };
  }

  private async page(
    where: Prisma.AuditLogWhereInput,
    query: { page?: number; limit?: number },
  ): Promise<{ rows: AuditLogWithOrganization[]; total: number; page: number; limit: number }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    const [rows, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { timestamp: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: { organization: { select: { name: true } } },
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return { rows, total, page, limit };
  }

  private meta(total: number, page: number, limit: number) {
    return { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) };
  }

  /**
   * Registra una acción que no salió de una petición HTTP (la ejecutó la plataforma), como la
   * ejecución de un evento programado. El actor es "Sistema". Nunca lanza.
   */
  async recordSystem(entry: {
    organizationId: string | null;
    action: string;
    resource: string;
    resourceId?: string | null;
    success: boolean;
    errorMessage?: string | null;
    metadata?: Prisma.InputJsonValue;
  }): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          userId: null,
          userEmail: SYSTEM_ACTOR_EMAIL,
          userName: 'Sistema',
          actorRole: null,
          action: entry.action,
          resource: entry.resource,
          resourceId: entry.resourceId ?? null,
          method: 'SYSTEM',
          endpoint: `system/${entry.resource}`,
          changes: Prisma.DbNull,
          metadata: entry.metadata ?? Prisma.DbNull,
          ipAddress: '',
          userAgent: null,
          statusCode: entry.success ? 200 : 500,
          success: entry.success,
          errorMessage: shortError(entry.errorMessage ?? undefined) ?? null,
          duration: null,
          organizationId: entry.organizationId,
        },
      });
    } catch (error) {
      this.logger.warn(
        `No se pudo registrar en la bitácora la acción de sistema ${entry.action}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * Purga según `AUDIT_LOG_RETENTION_DAYS`. La ejecuta a diario el evento de plataforma
   * `PURGE_AUDIT_LOGS`. Sin la variable (o con un valor inválido) no
   * hace nada: borrar evidencia con un plazo equivocado no tiene vuelta atrás.
   */
  async purgeExpired(): Promise<number> {
    const raw = process.env[RETENTION_ENV];
    const days = Number(raw);
    if (!raw || !Number.isInteger(days) || days <= 0) {
      this.logger.debug(`${RETENTION_ENV} sin definir: la bitácora no se purga`);
      return 0;
    }

    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const { count } = await this.prisma.auditLog.deleteMany({
      where: { timestamp: { lt: cutoff } },
    });
    if (count > 0) {
      this.logger.log(`Bitácora: ${count} eventos de más de ${days} días eliminados`);
    }
    return count;
  }

  /**
   * Quién actuó. Con sesión, el usuario del token. Sin ella (login, recuperar contraseña), el
   * correo que se intentó, y si existe esa cuenta, su id y su rol: así un intento fallido sobre
   * una cuenta real queda ligado a ella.
   */
  private async resolveActor(event: AuditEvent): Promise<{
    userId?: string;
    email: string;
    name: string;
    role?: UserRole;
    organizationId?: string;
  }> {
    const actor = event.actor;
    if (actor?.sub) {
      return {
        userId: actor.sub,
        email: actor.email ?? '',
        name: actor.name ?? '',
        role: this.asRole(actor.role),
        organizationId: actor.organizationId,
      };
    }

    const bodyEmail =
      event.body && typeof event.body === 'object'
        ? (event.body as Record<string, unknown>).email
        : undefined;
    const email = normalizeEmail(typeof bodyEmail === 'string' ? bodyEmail : actor?.email);
    if (!email) return { email: '', name: '' };

    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, name: true, role: true, organizationId: true },
    });
    return user
      ? {
          userId: user.id,
          email,
          name: user.name,
          role: user.role,
          organizationId: user.organizationId,
        }
      : { email, name: '' };
  }

  /**
   * La organización AFECTADA. Para un usuario normal, la suya. Para un super admin, la del recurso
   * que tocó: la que venga en la ruta, la query o el body, o la del recurso si es uno que se puede
   * ubicar (workflow, conversación, ejecución). Sin forma de saberla (catálogos globales) queda
   * en null.
   */
  private async resolveOrganization(
    event: AuditEvent,
    actor: { role?: UserRole; organizationId?: string },
  ): Promise<string | null> {
    if (actor.role !== UserRole.SUPER_ADMIN) return actor.organizationId ?? null;

    const { params, query, body, target } = event;
    const fromBody =
      body && typeof body === 'object' ? (body as Record<string, unknown>).organizationId : undefined;
    const explicit =
      params.organizationId ??
      (typeof query.organizationId === 'string' ? query.organizationId : undefined) ??
      (typeof fromBody === 'string' ? fromBody : undefined) ??
      (target.resource.split('/')[0] === 'organizations' ? params.id : undefined);

    if (explicit) {
      // Un id inventado en la query rompería la llave foránea y se perdería el evento entero.
      const exists = await this.prisma.organization.findUnique({
        where: { id: explicit },
        select: { id: true },
      });
      return exists?.id ?? null;
    }

    if (target.resource === 'workflows' && params.id) {
      const workflow = await this.prisma.workflow.findUnique({
        where: { id: params.id },
        select: { organizationId: true },
      });
      return workflow?.organizationId ?? null;
    }
    if (target.resource === 'conversations' && params.id) {
      const conversation = await this.prisma.conversation.findUnique({
        where: { id: params.id },
        select: { organizationId: true },
      });
      return conversation?.organizationId ?? null;
    }
    if (params.executionId) {
      const execution = await this.prisma.execution.findUnique({
        where: { id: params.executionId },
        select: { organizationId: true },
      });
      return execution?.organizationId ?? null;
    }
    return null;
  }

  private asRole(role?: string): UserRole | undefined {
    const upper = role?.toUpperCase();
    return upper && (Object.values(UserRole) as string[]).includes(upper)
      ? (upper as UserRole)
      : undefined;
  }

  private changedFields(row: AuditLogWithOrganization): string[] {
    const fields = (row.changes as { fields?: unknown } | null)?.fields;
    return Array.isArray(fields) ? fields.filter((f): f is string => typeof f === 'string') : [];
  }

  private toOrganizationDto(row: AuditLogWithOrganization): OrganizationAuditLogDto {
    const isSupport = row.actorRole === UserRole.SUPER_ADMIN;
    const actorKind = isSupport
      ? OrganizationAuditActorKind.SUPPORT
      : row.userId
        ? OrganizationAuditActorKind.MEMBER
        : OrganizationAuditActorKind.UNKNOWN;
    return {
      id: row.id,
      timestamp: row.timestamp.toISOString(),
      actorKind,
      userId: isSupport ? null : row.userId,
      userName: isSupport ? '' : row.userName,
      userEmail: isSupport ? '' : row.userEmail,
      ipAddress: isSupport ? null : row.ipAddress || null,
      action: row.action,
      resource: row.resource,
      success: row.success,
    };
  }

  private toDto(row: AuditLogWithOrganization): AuditLogDto {
    return {
      id: row.id,
      timestamp: row.timestamp.toISOString(),
      userId: row.userId,
      userEmail: row.userEmail,
      userName: row.userName,
      actorRole: row.actorRole as AuditLogDto['actorRole'],
      action: row.action,
      resource: row.resource,
      resourceId: row.resourceId,
      method: row.method,
      endpoint: row.endpoint,
      statusCode: row.statusCode,
      success: row.success,
      errorMessage: row.errorMessage,
      duration: row.duration,
      ipAddress: row.ipAddress,
      userAgent: row.userAgent,
      organizationId: row.organizationId,
      organizationName: row.organization?.name ?? null,
      changedFields: this.changedFields(row),
    };
  }
}
