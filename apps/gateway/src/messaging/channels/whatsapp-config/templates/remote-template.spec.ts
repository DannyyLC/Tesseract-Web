import { normalizeRemoteTemplate } from './remote-template';

const body = (text: string) => ({ type: 'BODY', text });

describe('normalizeRemoteTemplate', () => {
  it('posicional de Meta: id, estado, categoría y variable_1…n por el mayor índice', () => {
    const template = normalizeRemoteTemplate({
      id: '111',
      name: 'recordatorio',
      language: 'es_MX',
      status: 'APPROVED',
      category: 'UTILITY',
      parameter_format: 'POSITIONAL',
      components: [body('Hola {{1}}, su cita es el {{2}}. Gracias {{1}}')],
    });

    expect(template).toEqual({
      externalId: '111',
      name: 'recordatorio',
      language: 'es_MX',
      status: 'APPROVED',
      category: 'UTILITY',
      parameterFormat: 'POSITIONAL',
      body: 'Hola {{1}}, su cita es el {{2}}. Gracias {{1}}',
      bodyVariables: ['variable_1', 'variable_2'],
      unsupportedReason: null,
      headerFormat: null,
      components: [body('Hola {{1}}, su cita es el {{2}}. Gracias {{1}}')],
      rejectionReason: null,
      submittedAt: null,
    });
  });

  it('motivo de rechazo (Meta y YCloud) y fecha de envío de YCloud; NONE no es un motivo', () => {
    const meta = normalizeRemoteTemplate({
      name: 'a',
      language: 'es_MX',
      status: 'REJECTED',
      rejected_reason: 'INVALID_FORMAT',
      components: [body('Hola')],
    });
    const ycloud = normalizeRemoteTemplate({
      name: 'b',
      language: 'es_MX',
      status: 'REJECTED',
      reason: 'TAG_CONTENT_MISMATCH',
      createTime: '2026-12-01T10:00:00.000Z',
      components: [body('Hola')],
    });
    const approved = normalizeRemoteTemplate({
      name: 'c',
      language: 'es_MX',
      status: 'APPROVED',
      rejected_reason: 'NONE',
      createTime: 'no es fecha',
      components: [body('Hola')],
    });

    expect(meta?.rejectionReason).toBe('INVALID_FORMAT');
    expect(ycloud?.rejectionReason).toBe('TAG_CONTENT_MISMATCH');
    expect(ycloud?.submittedAt).toEqual(new Date('2026-12-01T10:00:00.000Z'));
    expect(approved?.rejectionReason).toBeNull();
    expect(approved?.submittedAt).toBeNull();
  });

  it('NAMED de Meta: los nombres en orden de aparición y sin repetir', () => {
    const template = normalizeRemoteTemplate({
      name: 'seguimiento',
      language: 'es_MX',
      status: 'APPROVED',
      parameter_format: 'NAMED',
      components: [body('Hola {{nombre}}, ¿pudo revisar {{ producto }}? {{nombre}}')],
    });

    expect(template?.parameterFormat).toBe('NAMED');
    expect(template?.bodyVariables).toEqual(['nombre', 'producto']);
  });

  it('YCloud no trae parameter_format: se deduce del texto y el id es officialTemplateId', () => {
    const named = normalizeRemoteTemplate({
      officialTemplateId: '222',
      name: 'a',
      language: 'es',
      status: 'approved',
      components: [body('Hola {{nombre}}')],
    });
    const positional = normalizeRemoteTemplate({
      name: 'b',
      language: 'es',
      status: 'APPROVED',
      components: [body('Hola {{1}}')],
    });
    const none = normalizeRemoteTemplate({
      name: 'c',
      language: 'es',
      status: 'APPROVED',
      components: [body('Hola')],
    });

    expect(named).toMatchObject({ externalId: '222', parameterFormat: 'NAMED', status: 'APPROVED' });
    expect(positional).toMatchObject({ parameterFormat: 'POSITIONAL', bodyVariables: ['variable_1'] });
    expect(none).toMatchObject({ parameterFormat: 'POSITIONAL', bodyVariables: [] });
  });

  it('header con imagen: se puede enviar y queda su formato', () => {
    const template = normalizeRemoteTemplate({
      name: 'promo',
      language: 'es_MX',
      components: [{ type: 'HEADER', format: 'image' }, body('Hola {{1}}')],
    });
    expect(template).toMatchObject({ unsupportedReason: null, headerFormat: 'IMAGE' });
  });

  it('headerFormat es null sin header', () => {
    expect(normalizeRemoteTemplate({ name: 'x', language: 'es', components: [body('Hola')] })).toMatchObject({
      headerFormat: null,
    });
  });

  it('ignora una plantilla sin nombre o sin idioma', () => {
    expect(normalizeRemoteTemplate({ language: 'es' })).toBeNull();
    expect(normalizeRemoteTemplate({ name: 'x', language: '  ' })).toBeNull();
  });

  it.each([
    ['autenticación', { category: 'AUTHENTICATION', components: [body('Código {{1}}')] }, 'authentication'],
    ['header con video', { components: [{ type: 'HEADER', format: 'VIDEO' }, body('Hola')] }, 'header_media'],
    [
      'header con variable',
      { components: [{ type: 'HEADER', format: 'TEXT', text: 'Hola {{1}}' }, body('x')] },
      'header_variables',
    ],
    [
      'botón URL con variable',
      {
        components: [
          body('x'),
          { type: 'BUTTONS', buttons: [{ type: 'URL', url: 'https://a.mx/{{1}}' }] },
        ],
      },
      'button_variables',
    ],
    [
      'botón de copiar código',
      { components: [body('x'), { type: 'BUTTONS', buttons: [{ type: 'COPY_CODE' }] }] },
      'button_type',
    ],
    ['carrusel', { components: [body('x'), { type: 'CAROUSEL' }] }, 'component_type'],
  ])('no soportada: %s', (_label, raw, reason) => {
    const template = normalizeRemoteTemplate({ name: 'x', language: 'es', status: 'APPROVED', ...raw });
    expect(template?.unsupportedReason).toBe(reason);
  });

  it('soporta header de texto fijo, pie y botones fijos', () => {
    const template = normalizeRemoteTemplate({
      name: 'x',
      language: 'es',
      status: 'APPROVED',
      components: [
        { type: 'HEADER', format: 'TEXT', text: 'Recordatorio' },
        body('Hola {{1}}'),
        { type: 'FOOTER', text: 'Gracias' },
        {
          type: 'BUTTONS',
          buttons: [
            { type: 'QUICK_REPLY', text: 'Sí' },
            { type: 'URL', url: 'https://a.mx' },
            { type: 'PHONE_NUMBER' },
          ],
        },
      ],
    });
    expect(template?.unsupportedReason).toBeNull();
  });
});
