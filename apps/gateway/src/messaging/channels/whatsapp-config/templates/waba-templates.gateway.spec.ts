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
  let metaGraph: { createTemplate: jest.Mock; editTemplate: jest.Mock };
  let ycloud: { createTemplate: jest.Mock; editTemplate: jest.Mock };
  let logger: { error: jest.Mock };
  let gateway: WabaTemplatesGateway;
  const meta: WabaAccess = { provider: 'meta', wabaId: '123456789', accessToken: 'token' };
  const ycloudAccess: WabaAccess = { provider: 'ycloud', wabaId: '123456789' };

  beforeEach(() => {
    metaGraph = {
      createTemplate: jest.fn().mockResolvedValue({ id: '777', status: 'PENDING', category: 'UTILITY' }),
      editTemplate: jest.fn().mockResolvedValue({ success: true }),
    };
    ycloud = {
      createTemplate: jest.fn().mockResolvedValue({ officialTemplateId: '888', status: 'pending', category: 'utility' }),
      editTemplate: jest.fn().mockResolvedValue({ status: 'PENDING' }),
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

  describe('editTemplate', () => {
    const ref = { externalId: '777', name: 'recordatorio', language: 'es_MX' };

    it('Meta: por id de plantilla, posicional, sin categoría; queda en revisión', async () => {
      const result = await gateway.editTemplate(meta, ref, template.components);

      expect(metaGraph.editTemplate).toHaveBeenCalledWith('777', 'token', {
        components: template.components,
        parameter_format: 'POSITIONAL',
      });
      expect(result).toEqual({ status: 'PENDING' });
    });

    it('Meta: sin id numérico no llama (no se mete en la URL)', async () => {
      await expect(
        gateway.editTemplate(meta, { ...ref, externalId: '../me' }, template.components),
      ).rejects.toThrow('import it first');
      expect(metaGraph.editTemplate).not.toHaveBeenCalled();
    });

    it('YCloud: por WABA, nombre e idioma, y usa el estado que responde', async () => {
      ycloud.editTemplate.mockResolvedValue({ status: 'approved' });

      const result = await gateway.editTemplate(ycloudAccess, { ...ref, externalId: null }, template.components);

      expect(ycloud.editTemplate).toHaveBeenCalledWith('123456789', 'recordatorio', 'es_MX', {
        components: template.components,
      });
      expect(result).toEqual({ status: 'APPROVED' });
    });

    it('el límite de ediciones de Meta llega como 502 con su mensaje', async () => {
      metaGraph.editTemplate.mockRejectedValue(
        providerError({ error: { message: 'x', error_user_msg: 'Solo se puede editar una vez al día' } }),
      );

      await expect(gateway.editTemplate(meta, ref, template.components)).rejects.toThrow(
        'Solo se puede editar una vez al día',
      );
    });
  });
});
