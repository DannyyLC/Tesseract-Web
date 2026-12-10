import { BadGatewayException, ConflictException } from '@nestjs/common';
import { AxiosError, AxiosHeaders } from 'axios';
import { WabaTemplatesGateway, WabaAccess } from './waba-templates.gateway';

const providerError = (data: unknown) =>
  new AxiosError('Request failed', '400', undefined, undefined, {
    status: 400,
    statusText: 'Bad Request',
    headers: {},
    config: { headers: new AxiosHeaders() },
    data,
  });

const template = {
  name: 'recordatorio',
  language: 'es_MX',
  category: 'UTILITY',
  components: [{ type: 'BODY', text: 'Hola {{1}}', example: { body_text: [['Ana']] } }],
};

describe('WabaTemplatesGateway.createTemplate', () => {
  let metaGraph: { createTemplate: jest.Mock };
  let ycloud: { createTemplate: jest.Mock };
  let logger: { error: jest.Mock };
  let gateway: WabaTemplatesGateway;
  const meta: WabaAccess = { provider: 'meta', wabaId: '123456789', accessToken: 'token' };
  const ycloudAccess: WabaAccess = { provider: 'ycloud', wabaId: '123456789' };

  beforeEach(() => {
    metaGraph = { createTemplate: jest.fn().mockResolvedValue({ id: '777', status: 'PENDING', category: 'UTILITY' }) };
    ycloud = {
      createTemplate: jest.fn().mockResolvedValue({ officialTemplateId: '888', status: 'pending', category: 'utility' }),
    };
    logger = { error: jest.fn() };
    gateway = new WabaTemplatesGateway({} as any, metaGraph as any, ycloud as any, logger as any);
  });

  it('Meta: siempre posicional, con el token del número', async () => {
    const created = await gateway.createTemplate(meta, template);

    expect(metaGraph.createTemplate).toHaveBeenCalledWith('123456789', 'token', {
      ...template,
      parameter_format: 'POSITIONAL',
    });
    expect(created).toEqual({ externalId: '777', status: 'PENDING', category: 'UTILITY' });
  });

  it('YCloud: manda el wabaId en el cuerpo y normaliza estado y categoría', async () => {
    const created = await gateway.createTemplate(ycloudAccess, template);

    expect(ycloud.createTemplate).toHaveBeenCalledWith({ wabaId: '123456789', ...template });
    expect(created).toEqual({ externalId: '888', status: 'PENDING', category: 'UTILITY' });
  });

  it('sin estado en la respuesta queda PENDING', async () => {
    metaGraph.createTemplate.mockResolvedValue({ id: '777' });

    await expect(gateway.createTemplate(meta, template)).resolves.toMatchObject({
      status: 'PENDING',
      category: null,
    });
  });

  it('el duplicado de Meta es un 409', async () => {
    metaGraph.createTemplate.mockRejectedValue(
      providerError({ error: { message: 'dup', error_subcode: 2388024 } }),
    );

    await expect(gateway.createTemplate(meta, template)).rejects.toBeInstanceOf(ConflictException);
  });

  it('otro rechazo es un 502 con el mensaje para personas, y el token no va al log', async () => {
    metaGraph.createTemplate.mockRejectedValue(
      providerError({ error: { message: 'Invalid parameter', error_user_msg: 'El cuerpo es muy corto' } }),
    );

    const promise = gateway.createTemplate(meta, template);
    await expect(promise).rejects.toBeInstanceOf(BadGatewayException);
    await expect(promise).rejects.toThrow('meta rejected the request: El cuerpo es muy corto');
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('token');
  });
});
