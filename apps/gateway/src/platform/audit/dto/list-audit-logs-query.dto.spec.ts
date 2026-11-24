import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { ListOrganizationAuditLogsQueryDto } from './list-audit-logs-query.dto';

describe('ListOrganizationAuditLogsQueryDto', () => {
  // Las mismas opciones que el ValidationPipe global de main.ts.
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  const validate = (value: Record<string, unknown>) =>
    pipe.transform(value, { type: 'query', metatype: ListOrganizationAuditLogsQueryDto });

  it('rechaza organizationId: la organización sale de la sesión, no del request', async () => {
    await expect(validate({ organizationId: 'otra-org' })).rejects.toThrow(BadRequestException);
  });

  it('acepta los filtros propios y convierte la paginación', async () => {
    const dto = (await validate({
      scope: 'SUPER_ADMIN',
      result: 'failure',
      search: 'ana',
      userId: '3f0e8a52-6f53-4c55-9d38-2b1f1c6e4b11',
      page: '2',
      limit: '50',
    })) as ListOrganizationAuditLogsQueryDto;
    expect(dto).toEqual(expect.objectContaining({ page: 2, limit: 50, result: 'failure' }));
  });

  it('no acepta más de 100 por página', async () => {
    await expect(validate({ limit: '500' })).rejects.toThrow(BadRequestException);
  });
});
