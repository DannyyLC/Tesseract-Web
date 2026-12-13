import {
  WhatsAppTemplateDraft,
  buildTemplateDraftComponents,
  renumberTemplatePlaceholders,
  validateTemplateDraft,
} from '@tesseract/types';

/** Vive en `@tesseract/types` (lo comparten panel y gateway); se prueba aquí, donde corre Jest. */
function draft(overrides: Partial<WhatsAppTemplateDraft> = {}): WhatsAppTemplateDraft {
  return {
    name: 'recordatorio_cita',
    language: 'es_MX',
    category: 'UTILITY',
    body: 'Hola {{1}}, su cita es el {{2}}. Gracias.',
    variables: [
      { name: 'nombre_cliente', example: 'Ana' },
      { name: 'fecha_cita', example: 'lunes 3' },
    ],
    ...overrides,
  };
}

const codes = (value: WhatsAppTemplateDraft) => validateTemplateDraft(value).errors.map((e) => e.code);

describe('validateTemplateDraft', () => {
  it('un borrador correcto no tiene errores ni avisos', () => {
    expect(validateTemplateDraft(draft())).toEqual({ errors: [], warnings: [] });
  });

  it('nombre: obligatorio, minúsculas, números y guion bajo', () => {
    expect(codes(draft({ name: ' ' }))).toEqual(['name_required']);
    expect(codes(draft({ name: 'Recordatorio Cita' }))).toEqual(['name_invalid']);
  });

  it('idioma y categoría', () => {
    expect(codes(draft({ language: 'español' }))).toEqual(['language_invalid']);
    expect(codes(draft({ category: 'AUTHENTICATION' as never }))).toEqual(['category_invalid']);
  });

  it('solo posicionales, secuenciales y uno por variable', () => {
    expect(codes(draft({ body: 'Hola {{nombre}}, el {{2}}.' }))).toEqual(['placeholders_not_positional']);
    expect(codes(draft({ body: 'Hola {{1}}, el {{3}}.' }))).toEqual(['placeholders_not_sequential']);
    expect(codes(draft({ body: 'Hola {{1}}.' }))).toEqual(['placeholders_mismatch']);
    expect(codes(draft({ body: 'Hola {{1}} {{2}}.' }))).toEqual(['placeholders_adjacent']);
  });

  it('variables: nombre válido y único, con ejemplo', () => {
    const result = validateTemplateDraft(
      draft({
        variables: [
          { name: 'nombre', example: '' },
          { name: 'nombre', example: 'x' },
        ],
      }),
    );
    expect(result.errors).toEqual([
      { field: 'variables.0.example', code: 'variable_example_required' },
      { field: 'variables.1.name', code: 'variable_name_duplicate' },
    ]);
  });

  it('avisa (sin bloquear) de una variable al inicio o al final', () => {
    const result = validateTemplateDraft(draft({ body: '{{1}}, su cita es el {{2}}' }));
    expect(result.errors).toEqual([]);
    expect(result.warnings.map((w) => w.code)).toEqual(['variable_at_start', 'variable_at_end']);
  });

  it('header y pie sin variables', () => {
    expect(codes(draft({ header: 'Hola {{1}}', footer: 'Pie {{1}}' }))).toEqual([
      'header_variables',
      'footer_variables',
    ]);
  });

  it('botones: respuestas rápidas juntas y al principio, límites por tipo', () => {
    expect(
      codes(
        draft({
          buttons: [
            { type: 'QUICK_REPLY', text: 'Sí' },
            { type: 'URL', text: 'Ver', url: 'https://example.com' },
            { type: 'QUICK_REPLY', text: 'No' },
          ],
        }),
      ),
    ).toEqual(['quick_replies_not_grouped']);
    expect(
      codes(
        draft({
          buttons: [
            { type: 'PHONE_NUMBER', text: 'Llamar', phoneNumber: '+525511111111' },
            { type: 'PHONE_NUMBER', text: 'Otro', phoneNumber: '+525522222222' },
          ],
        }),
      ),
    ).toEqual(['too_many_phone_buttons']);
    expect(
      codes(
        draft({
          buttons: [
            { type: 'URL', text: 'Ver', url: 'ftp://example.com' },
            { type: 'PHONE_NUMBER', text: 'Llamar', phoneNumber: '5511111111' },
          ],
        }),
      ),
    ).toEqual(['button_url_invalid', 'button_phone_invalid']);
  });
});

describe('renumberTemplatePlaceholders', () => {
  it('renumera en orden de aparición y acomoda las variables', () => {
    const result = renumberTemplatePlaceholders('Cita el {{2}} para {{1}}', [
      { name: 'nombre', example: 'Ana' },
      { name: 'fecha', example: 'lunes' },
    ]);
    expect(result).toEqual({
      body: 'Cita el {{1}} para {{2}}',
      variables: [
        { name: 'fecha', example: 'lunes' },
        { name: 'nombre', example: 'Ana' },
      ],
    });
  });

  it('al borrar una de en medio, la siguiente toma su lugar con su nombre', () => {
    const result = renumberTemplatePlaceholders('Hola {{1}}, el {{3}}', [
      { name: 'a', example: '1' },
      { name: 'b', example: '2' },
      { name: 'c', example: '3' },
    ]);
    expect(result.body).toBe('Hola {{1}}, el {{2}}');
    expect(result.variables.map((v) => v.name)).toEqual(['a', 'c']);
  });

  it('un número sin variable recibe una vacía; lo no numérico se deja', () => {
    const result = renumberTemplatePlaceholders('{{5}} y {{nombre}}', []);
    expect(result).toEqual({ body: '{{1}} y {{nombre}}', variables: [{ name: '', example: '' }] });
  });
});

describe('buildTemplateDraftComponents', () => {
  it('arma header, cuerpo con ejemplos en orden, pie y botones', () => {
    const components = buildTemplateDraftComponents(
      draft({
        header: ' Aviso ',
        footer: 'Responda STOP',
        buttons: [
          { type: 'QUICK_REPLY', text: 'Confirmar' },
          { type: 'URL', text: 'Ver', url: 'https://example.com' },
          { type: 'PHONE_NUMBER', text: 'Llamar', phoneNumber: '+525511111111' },
        ],
      }),
    );
    expect(components).toEqual([
      { type: 'HEADER', format: 'TEXT', text: 'Aviso' },
      {
        type: 'BODY',
        text: 'Hola {{1}}, su cita es el {{2}}. Gracias.',
        example: { body_text: [['Ana', 'lunes 3']] },
      },
      { type: 'FOOTER', text: 'Responda STOP' },
      {
        type: 'BUTTONS',
        buttons: [
          { type: 'QUICK_REPLY', text: 'Confirmar' },
          { type: 'URL', text: 'Ver', url: 'https://example.com' },
          { type: 'PHONE_NUMBER', text: 'Llamar', phone_number: '+525511111111' },
        ],
      },
    ]);
  });

  it('sin variables no manda example', () => {
    const components = buildTemplateDraftComponents(draft({ body: 'Gracias por su visita.', variables: [] }));
    expect(components).toEqual([{ type: 'BODY', text: 'Gracias por su visita.' }]);
  });
});

describe('header de imagen', () => {
  it('exige la imagen subida y no revisa el texto del header', () => {
    expect(codes(draft({ headerFormat: 'IMAGE' }))).toEqual(['header_image_required']);
    expect(
      codes(draft({ headerFormat: 'IMAGE', headerImageId: 'img-1', header: 'x'.repeat(200) })),
    ).toEqual([]);
  });

  it('rechaza un formato que no se sabe crear', () => {
    expect(codes(draft({ headerFormat: 'VIDEO' as never }))).toEqual(['header_format_invalid']);
  });

  it('arma el header con el enlace del ejemplo', () => {
    const components = buildTemplateDraftComponents(
      draft({ headerFormat: 'IMAGE', headerImageId: 'img-1', header: 'ignorado' }),
      'https://signed/sample.jpg',
    );
    expect(components[0]).toEqual({
      type: 'HEADER',
      format: 'IMAGE',
      example: { header_url: ['https://signed/sample.jpg'] },
    });
    expect(components).toHaveLength(2);
  });

  it('sin enlace no arma la plantilla: Meta revisaría otra cosa', () => {
    expect(() => buildTemplateDraftComponents(draft({ headerFormat: 'IMAGE', headerImageId: 'img-1' }))).toThrow(
      'sample image',
    );
  });
});
