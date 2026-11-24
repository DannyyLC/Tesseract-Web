import { EventEmitter } from 'events';
import { CallHandler, ExecutionContext, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of, throwError } from 'rxjs';
import { AuditInterceptor } from './audit.interceptor';
import { AUDIT_METADATA_KEY, SKIP_AUDIT_METADATA_KEY } from './audit.decorator';
import { AuditService } from './audit.service';

describe('AuditInterceptor', () => {
  const record = jest.fn().mockResolvedValue(undefined);
  const audit = { record } as unknown as AuditService;
  const metadata = new Map<string, unknown>();
  const reflector = {
    getAllAndOverride: (key: string) => metadata.get(key),
  } as unknown as Reflector;
  const interceptor = new AuditInterceptor(reflector, audit);

  const setup = ({ path, method = 'GET', role }: { path: string; method?: string; role?: string }) => {
    const response = Object.assign(new EventEmitter(), {
      statusCode: 200,
      writableFinished: true,
      writeHead(this: unknown, _status?: number) {
        return this;
      },
    });
    const request = {
      method,
      route: { path },
      params: { id: 'x1' },
      query: {},
      body: {},
      ip: '9.9.9.9',
      user: role ? { sub: 'u1', email: 'u@x.mx', name: 'U', role, organizationId: 'o1' } : undefined,
      get: () => 'jest-agent',
    };
    const context = {
      getType: () => 'http',
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
    } as unknown as ExecutionContext;
    return { context, response };
  };

  const handler = (value: unknown = { ok: true }): CallHandler => ({ handle: () => of(value) });

  beforeEach(() => {
    record.mockClear();
    metadata.clear();
  });

  it('registra solas las rutas de /admin de un super admin, al cerrarse la respuesta', async () => {
    const { context, response } = setup({ path: '/api/admin/conversations/:id', role: 'SUPER_ADMIN' });

    await lastValueFrom(interceptor.intercept(context, handler()));
    expect(record).not.toHaveBeenCalled();

    response.emit('close');
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { action: 'view', resource: 'conversations', resourceIdParam: 'id' },
        endpoint: '/api/admin/conversations/:id',
        statusCode: 200,
        ipAddress: '9.9.9.9',
        userAgent: 'jest-agent',
      }),
    );
  });

  it('no registra rutas normales sin @Audit', async () => {
    const { context, response } = setup({ path: '/api/conversations/:id', role: 'OWNER' });
    await lastValueFrom(interceptor.intercept(context, handler()));
    response.emit('close');
    expect(record).not.toHaveBeenCalled();
  });

  it('no registra /admin si quien llama no es super admin (p. ej. el worker interno)', async () => {
    const { context, response } = setup({ path: '/api/admin/workflows/internal/test-execute' });
    await lastValueFrom(interceptor.intercept(context, handler()));
    response.emit('close');
    expect(record).not.toHaveBeenCalled();
  });

  it('@Audit registra aunque no haya sesión (login)', async () => {
    metadata.set(AUDIT_METADATA_KEY, { action: 'login', resource: 'auth', resourceIdParam: 'id' });
    const { context, response } = setup({ path: '/api/auth/login', method: 'POST' });

    await lastValueFrom(interceptor.intercept(context, handler()));
    response.statusCode = 401;
    response.emit('close');

    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ target: expect.objectContaining({ action: 'login' }), statusCode: 401 }),
    );
  });

  it('@SkipAudit excluye una ruta de /admin', async () => {
    metadata.set(SKIP_AUDIT_METADATA_KEY, true);
    const { context, response } = setup({ path: '/api/admin/conversations', role: 'SUPER_ADMIN' });
    await lastValueFrom(interceptor.intercept(context, handler()));
    response.emit('close');
    expect(record).not.toHaveBeenCalled();
  });

  it('guarda el mensaje del error y lo deja seguir', async () => {
    const { context, response } = setup({ path: '/api/admin/conversations/:id', role: 'SUPER_ADMIN' });
    const failing: CallHandler = { handle: () => throwError(() => new NotFoundException('No existe')) };

    await expect(lastValueFrom(interceptor.intercept(context, failing))).rejects.toThrow('No existe');
    response.statusCode = 404;
    response.emit('close');

    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 404, errorMessage: 'No existe' }),
    );
  });

  it('registra el código que salió, aunque Nest lo cambie después de responder', async () => {
    metadata.set(AUDIT_METADATA_KEY, { action: 'login', resource: 'auth', resourceIdParam: 'id' });
    const { context, response } = setup({ path: '/api/auth/login', method: 'POST' });

    await lastValueFrom(interceptor.intercept(context, handler()));
    response.writeHead(400);
    // El "Cannot set headers after they are sent" de un doble envío deja 500 sobre un 400 ya enviado.
    response.statusCode = 500;
    response.emit('close');

    expect(record).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 400 }));
  });

  it('una conexión cortada queda marcada', async () => {
    const { context, response } = setup({ path: '/api/admin/conversations/:id', role: 'SUPER_ADMIN' });
    await lastValueFrom(interceptor.intercept(context, handler()));
    response.writableFinished = false;
    response.emit('close');
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ errorMessage: 'Conexión cerrada antes de terminar' }),
    );
  });
});
