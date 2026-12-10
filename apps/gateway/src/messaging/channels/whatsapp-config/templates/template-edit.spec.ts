import { EditableTemplateFields, draftFromTemplate, templateEditBlockReason } from '@tesseract/types';

/** Vive en `@tesseract/types`; se prueba aquí, donde corre Jest. */
const template = (overrides: Partial<EditableTemplateFields> = {}): EditableTemplateFields => ({
  name: 'recordatorio',
  language: 'es_MX',
  category: 'UTILITY',
  displayName: 'Recordatorio',
  status: 'APPROVED',
  parameterFormat: 'POSITIONAL',
  unsupportedReason: null,
  externalId: '777',
  variables: { body: ['nombre', 'fecha'] },
  components: [
    { type: 'HEADER', format: 'TEXT', text: 'Aviso' },
    { type: 'BODY', text: 'Hola {{1}}, su cita es el {{2}}.', example: { body_text: [['Ana', 'lunes']] } },
    { type: 'FOOTER', text: 'Pie' },
    {
      type: 'BUTTONS',
      buttons: [
        { type: 'QUICK_REPLY', text: 'Sí' },
        { type: 'URL', text: 'Ver', url: 'https://example.com' },
        { type: 'PHONE_NUMBER', text: 'Llamar', phone_number: '+525511111111' },
      ],
    },
  ],
  ...overrides,
});

describe('draftFromTemplate', () => {
  it('rearma el borrador con nombres del equipo y ejemplos de Meta', () => {
    expect(draftFromTemplate(template())).toEqual({
      name: 'recordatorio',
      language: 'es_MX',
      category: 'UTILITY',
      displayName: 'Recordatorio',
      header: 'Aviso',
      body: 'Hola {{1}}, su cita es el {{2}}.',
      footer: 'Pie',
      variables: [
        { name: 'nombre', example: 'Ana' },
        { name: 'fecha', example: 'lunes' },
      ],
      buttons: [
        { type: 'QUICK_REPLY', text: 'Sí' },
        { type: 'URL', text: 'Ver', url: 'https://example.com' },
        { type: 'PHONE_NUMBER', text: 'Llamar', phoneNumber: '+525511111111' },
      ],
    });
  });

  it('sin nombres o ejemplos guardados, los completa para que el formulario los pida', () => {
    const draft = draftFromTemplate(
      template({ variables: null, components: [{ type: 'BODY', text: 'Hola {{1}}.' }] }),
    );
    expect(draft?.variables).toEqual([{ name: 'variable_1', example: '' }]);
  });

  it('lo que el formulario no sabe armar devuelve null', () => {
    expect(draftFromTemplate(template({ components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'x' }] }))).toBeNull();
    expect(draftFromTemplate(template({ components: [{ type: 'BODY', text: 'x' }, { type: 'CAROUSEL' }] }))).toBeNull();
    expect(
      draftFromTemplate(
        template({ components: [{ type: 'BODY', text: 'x' }, { type: 'BUTTONS', buttons: [{ type: 'OTP' }] }] }),
      ),
    ).toBeNull();
  });
});

describe('templateEditBlockReason', () => {
  it('editable: aprobada, rechazada o pausada, posicional y con lo necesario', () => {
    for (const status of ['APPROVED', 'REJECTED', 'PAUSED']) {
      expect(templateEditBlockReason(template({ status }), 'meta')).toBeNull();
    }
  });

  it('cada motivo de bloqueo', () => {
    expect(templateEditBlockReason(template({ status: 'PENDING' }), 'meta')).toBe('status');
    expect(templateEditBlockReason(template({ parameterFormat: 'NAMED' }), 'meta')).toBe('named');
    expect(templateEditBlockReason(template({ unsupportedReason: 'header_media' }), 'meta')).toBe('unsupported');
    expect(templateEditBlockReason(template({ components: null }), 'meta')).toBe('no_components');
    expect(templateEditBlockReason(template({ externalId: null }), 'meta')).toBe('no_external_id');
    // YCloud edita por nombre + idioma: no necesita el id.
    expect(templateEditBlockReason(template({ externalId: null }), 'ycloud')).toBeNull();
  });
});
