import {
  changedFieldNames,
  deriveAdminTarget,
  isAdminRoute,
  resolveAction,
  shortError,
} from './audit-route';

describe('deriveAdminTarget', () => {
  it.each([
    ['GET', '/api/admin/conversations', { action: 'list', resource: 'conversations' }],
    [
      'GET',
      '/api/admin/conversations/:id',
      { action: 'view', resource: 'conversations', resourceIdParam: 'id' },
    ],
    [
      'PATCH',
      '/api/admin/conversations/:id',
      { action: 'update', resource: 'conversations', resourceIdParam: 'id' },
    ],
    [
      'POST',
      '/api/admin/organizations/:id/deactivate',
      { action: 'deactivate', resource: 'organizations', resourceIdParam: 'id' },
    ],
    [
      'POST',
      '/api/admin/workflows/:id/test-execute/stream',
      { action: 'test-execute-stream', resource: 'workflows', resourceIdParam: 'id' },
    ],
    [
      'PATCH',
      '/api/admin/organizations/:id/custom-limits',
      { action: 'update', resource: 'organizations/custom-limits', resourceIdParam: 'id' },
    ],
    [
      'GET',
      '/api/admin/workflows/test-executions/:executionId',
      { action: 'view', resource: 'workflows/test-executions', resourceIdParam: 'executionId' },
    ],
    [
      'DELETE',
      '/api/admin/organizations/:organizationId/datasets/:id/records/:recordId',
      { action: 'delete', resource: 'organizations/datasets/records', resourceIdParam: 'recordId' },
    ],
    ['POST', '/api/admin/workflows', { action: 'create', resource: 'workflows' }],
  ])('%s %s', (method, pattern, expected) => {
    expect(deriveAdminTarget(method, pattern)).toEqual(expected);
  });
});

describe('isAdminRoute', () => {
  it('reconoce /api/admin y /admin, nada más', () => {
    expect(isAdminRoute('/api/admin/conversations')).toBe(true);
    expect(isAdminRoute('/admin/conversations')).toBe(true);
    expect(isAdminRoute('/api/conversations/:id')).toBe(false);
    expect(isAdminRoute('/api/workflows/admin')).toBe(false);
    expect(isAdminRoute('')).toBe(false);
  });
});

describe('changedFieldNames', () => {
  it('devuelve solo los nombres, ordenados, nunca los valores', () => {
    expect(changedFieldNames('PATCH', { name: 'Ana', email: 'a@b.mx' })).toEqual(['email', 'name']);
  });

  it('un GET, un body vacío o que no es objeto no aportan campos', () => {
    expect(changedFieldNames('GET', { a: 1 })).toEqual([]);
    expect(changedFieldNames('POST', undefined)).toEqual([]);
    expect(changedFieldNames('POST', 'texto')).toEqual([]);
    expect(changedFieldNames('POST', [1, 2])).toEqual([]);
  });
});

describe('shortError', () => {
  it('recorta los mensajes largos', () => {
    expect(shortError('x'.repeat(300))).toHaveLength(200);
    expect(shortError('corto')).toBe('corto');
    expect(shortError(undefined)).toBeUndefined();
  });
});

describe('resolveAction', () => {
  const toggle = { field: 'isActive', on: 'activate', off: 'deactivate' };

  it('toma la acción del booleano del body', () => {
    expect(resolveAction({ action: 'update', resource: 'x', toggle }, { isActive: true })).toBe(
      'activate',
    );
    expect(resolveAction({ action: 'update', resource: 'x', toggle }, { isActive: false })).toBe(
      'deactivate',
    );
  });

  it('se queda con la acción fija si el body no trae el booleano', () => {
    expect(resolveAction({ action: 'update', resource: 'x', toggle }, { isActive: 'true' })).toBe(
      'update',
    );
    expect(resolveAction({ action: 'update', resource: 'x', toggle }, undefined)).toBe('update');
    expect(resolveAction({ action: 'update', resource: 'x', toggle }, [true])).toBe('update');
  });

  it('sin interruptor devuelve la acción fija', () => {
    expect(resolveAction({ action: 'delete', resource: 'x' }, { isActive: false })).toBe('delete');
  });
});
