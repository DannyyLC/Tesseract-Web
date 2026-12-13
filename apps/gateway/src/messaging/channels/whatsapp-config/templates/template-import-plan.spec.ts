import { RemoteTemplate } from './remote-template';
import { LocalTemplate, planTemplateImport } from './template-import-plan';

const NOW = new Date('2026-12-09T12:00:00Z');

function remote(overrides: Partial<RemoteTemplate> = {}): RemoteTemplate {
  return {
    externalId: 'meta-1',
    name: 'recordatorio',
    language: 'es_MX',
    status: 'APPROVED',
    category: 'UTILITY',
    parameterFormat: 'POSITIONAL',
    body: 'Hola {{1}}, su cita es el {{2}}',
    bodyVariables: ['variable_1', 'variable_2'],
    unsupportedReason: null,
    headerFormat: null,
    components: [{ type: 'BODY', text: 'Hola {{1}}, su cita es el {{2}}' }],
    rejectionReason: null,
    submittedAt: null,
    ...overrides,
  };
}

function local(overrides: Partial<LocalTemplate> = {}): LocalTemplate {
  return {
    id: 'tpl-1',
    name: 'recordatorio',
    language: 'es_MX',
    variables: { body: ['nombre_paciente', 'fecha_cita'] },
    isActive: true,
    parameterFormat: null,
    status: 'APPROVED',
    submittedAt: null,
    ...overrides,
  };
}

describe('planTemplateImport', () => {
  it('crea las nuevas: activa solo si está aprobada y se puede enviar', () => {
    const plan = planTemplateImport(
      [],
      [
        remote(),
        remote({ name: 'pendiente', status: 'PENDING' }),
        remote({ name: 'con_imagen', unsupportedReason: 'header_media' }),
      ],
      NOW,
    );

    expect(plan.creates.map(({ name, isActive }) => ({ name, isActive }))).toEqual([
      { name: 'recordatorio', isActive: true },
      { name: 'pendiente', isActive: false },
      { name: 'con_imagen', isActive: false },
    ]);
    expect(plan.creates[0]).toMatchObject({
      externalId: 'meta-1',
      status: 'APPROVED',
      category: 'UTILITY',
      parameterFormat: 'POSITIONAL',
      body: 'Hola {{1}}, su cita es el {{2}}',
      variables: { body: ['variable_1', 'variable_2'] },
      syncedAt: NOW,
    });
    expect(plan.summary).toMatchObject({
      total: 3,
      created: [
        { name: 'recordatorio', language: 'es_MX' },
        { name: 'pendiente', language: 'es_MX' },
        { name: 'con_imagen', language: 'es_MX' },
      ],
      unsupported: [{ name: 'con_imagen', language: 'es_MX', reason: 'header_media' }],
    });
  });

  it('existente posicional con las mismas variables: respeta los nombres del equipo', () => {
    const plan = planTemplateImport([local()], [remote({ status: 'PAUSED' })], NOW);

    expect(plan.creates).toEqual([]);
    expect(plan.updates).toEqual([
      {
        id: 'tpl-1',
        data: expect.objectContaining({
          status: 'PAUSED',
          variables: { body: ['nombre_paciente', 'fecha_cita'] },
        }),
      },
    ]);
    // isActive es del equipo: la importación no lo toca en una existente.
    expect(plan.updates[0].data).not.toHaveProperty('isActive');
    expect(plan.summary.variablesReset).toEqual([]);
  });

  it('existente con otro número de variables: los reemplaza y lo reporta', () => {
    const plan = planTemplateImport(
      [local()],
      [remote({ body: 'Hola {{1}}', bodyVariables: ['variable_1'] })],
      NOW,
    );

    expect(plan.updates[0].data.variables).toEqual({ body: ['variable_1'] });
    expect(plan.summary.variablesReset).toEqual([{ name: 'recordatorio', language: 'es_MX' }]);
  });

  it('existente que pasó a NAMED: siempre los nombres de Meta', () => {
    const plan = planTemplateImport(
      [local()],
      [remote({ parameterFormat: 'NAMED', bodyVariables: ['nombre', 'fecha'] })],
      NOW,
    );

    expect(plan.updates[0].data).toMatchObject({
      parameterFormat: 'NAMED',
      variables: { body: ['nombre', 'fecha'] },
    });
    expect(plan.summary.variablesReset).toHaveLength(1);
  });

  it('existente NAMED que no cambió: no lo reporta como reemplazo', () => {
    const plan = planTemplateImport(
      [local({ parameterFormat: 'NAMED', variables: { body: ['nombre', 'fecha'] } })],
      [remote({ parameterFormat: 'NAMED', bodyVariables: ['nombre', 'fecha'] })],
      NOW,
    );
    expect(plan.summary.variablesReset).toEqual([]);
  });

  it('la llave es nombre + idioma: otro idioma es otra plantilla', () => {
    const plan = planTemplateImport([local({ language: 'es' })], [remote()], NOW);

    expect(plan.creates).toHaveLength(1);
    expect(plan.deactivations).toEqual(['tpl-1']);
  });

  it('las ausentes en la WABA se desactivan si estaban activas y nunca se borran', () => {
    const plan = planTemplateImport(
      [
        local({ id: 'activa', name: 'vieja' }),
        local({ id: 'inactiva', name: 'otra', isActive: false }),
        local(),
      ],
      [remote()],
      NOW,
    );

    expect(plan.deactivations).toEqual(['activa']);
    expect(plan.summary.deactivated).toEqual([{ name: 'vieja', language: 'es_MX' }]);
  });

  it('si la respuesta repite nombre + idioma, gana la primera', () => {
    const plan = planTemplateImport([], [remote(), remote({ status: 'REJECTED' })], NOW);

    expect(plan.creates).toHaveLength(1);
    expect(plan.creates[0].status).toBe('APPROVED');
    expect(plan.summary.total).toBe(2);
  });

  it('statusUpdatedAt solo se mueve si el estado cambió (y al crear)', () => {
    const same = planTemplateImport([local()], [remote()], NOW);
    expect(same.updates[0].data.statusUpdatedAt).toBeUndefined();

    const changed = planTemplateImport([local({ status: 'PENDING' })], [remote()], NOW);
    expect(changed.updates[0].data.statusUpdatedAt).toEqual(NOW);

    const created = planTemplateImport([], [remote()], NOW);
    expect(created.creates[0].statusUpdatedAt).toEqual(NOW);
  });

  it('submittedAt se toma del proveedor solo si no había uno guardado', () => {
    const sent = new Date('2026-12-01T10:00:00Z');
    const ours = new Date('2026-12-02T10:00:00Z');

    const fresh = planTemplateImport([local()], [remote({ submittedAt: sent })], NOW);
    expect(fresh.updates[0].data.submittedAt).toEqual(sent);

    const kept = planTemplateImport([local({ submittedAt: ours })], [remote({ submittedAt: sent })], NOW);
    expect(kept.updates[0].data.submittedAt).toBeUndefined();
  });

  it('guarda los componentes y el motivo de rechazo del proveedor', () => {
    const plan = planTemplateImport(
      [],
      [remote({ status: 'REJECTED', rejectionReason: 'INVALID_FORMAT' })],
      NOW,
    );

    expect(plan.creates[0]).toMatchObject({
      rejectionReason: 'INVALID_FORMAT',
      components: [{ type: 'BODY', text: 'Hola {{1}}, su cita es el {{2}}' }],
    });
  });
});
