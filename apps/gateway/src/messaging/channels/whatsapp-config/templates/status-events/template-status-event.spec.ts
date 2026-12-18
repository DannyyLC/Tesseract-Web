import {
  hasMetaNonTemplateChanges,
  hasMetaTemplateChanges,
  metaTemplateEventKey,
  parseMetaTemplateEvents,
  parseYCloudTemplateEvent,
} from './template-status-event';

const metaPayload = (field: string, value: Record<string, unknown>, time = 1751247548) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: '102290129340398', time, changes: [{ field, value }] }],
});

const statusValue = (event: string, extra: Record<string, unknown> = {}) => ({
  event,
  message_template_id: 1689556908129832,
  message_template_name: 'order_confirmation',
  message_template_language: 'en-US',
  reason: 'NONE',
  message_template_category: 'UTILITY',
  ...extra,
});

describe('parseMetaTemplateEvents', () => {
  it('aprobada (ejemplo de la documentación): id a texto, idioma en_US, sin motivo', () => {
    const [event] = parseMetaTemplateEvents(
      metaPayload('message_template_status_update', statusValue('APPROVED')),
    );
    expect(event).toEqual({
      provider: 'meta',
      wabaId: '102290129340398',
      externalId: '1689556908129832',
      name: 'order_confirmation',
      language: 'en_US',
      occurredAt: new Date(1751247548 * 1000),
      kind: 'status',
      providerEvent: 'APPROVED',
      status: 'APPROVED',
      rejectionReason: null,
      category: 'UTILITY',
    });
  });

  it('rechazada guarda el motivo; REINSTATED vuelve a APPROVED', () => {
    const [rejected] = parseMetaTemplateEvents(
      metaPayload('message_template_status_update', statusValue('REJECTED', { reason: 'INVALID_FORMAT' })),
    );
    const [reinstated] = parseMetaTemplateEvents(
      metaPayload('message_template_status_update', statusValue('REINSTATED')),
    );
    expect(rejected).toMatchObject({ kind: 'status', status: 'REJECTED', rejectionReason: 'INVALID_FORMAT' });
    expect(reinstated).toMatchObject({ kind: 'status', status: 'APPROVED', providerEvent: 'REINSTATED' });
  });

  it('FLAGGED y UNARCHIVED son avisos; LOCKED y LIMIT_EXCEEDED se descartan', () => {
    const kinds = ['FLAGGED', 'UNARCHIVED', 'LOCKED', 'LIMIT_EXCEEDED'].map(
      (event) =>
        parseMetaTemplateEvents(metaPayload('message_template_status_update', statusValue(event)) as any)[0]
          ?.kind,
    );
    expect(kinds).toEqual(['notice', 'notice', undefined, undefined]);
  });

  it('categoría: el cambio hecho se aplica; el aviso de 24 h es solo aviso', () => {
    const base = {
      message_template_id: 278077987957091,
      message_template_name: 'welcome_template',
      message_template_language: 'en-US',
    };
    const [done] = parseMetaTemplateEvents(
      metaPayload('template_category_update', { ...base, previous_category: 'UTILITY', new_category: 'MARKETING' }),
    );
    const [scheduled] = parseMetaTemplateEvents(
      metaPayload('template_category_update', { ...base, new_category: 'UTILITY', correct_category: 'MARKETING' }),
    );
    expect(done).toMatchObject({ kind: 'category', category: 'MARKETING' });
    expect(scheduled).toMatchObject({ kind: 'notice', notice: 'CATEGORY_CHANGE_SCHEDULED:MARKETING' });
  });

  it('ignora mensajes, otros objetos y cambios sin nombre o idioma', () => {
    expect(parseMetaTemplateEvents(metaPayload('messages', { messages: [] }) as any)).toEqual([]);
    expect(parseMetaTemplateEvents({ object: 'page', entry: [] } as any)).toEqual([]);
    expect(
      parseMetaTemplateEvents(
        metaPayload('message_template_status_update', statusValue('APPROVED', { message_template_name: '' })) as any,
      ),
    ).toEqual([]);
  });

  it('distingue lotes con solo plantillas de lotes mixtos', () => {
    const onlyTemplates = metaPayload('message_template_status_update', statusValue('APPROVED')) as any;
    const mixed = {
      object: 'whatsapp_business_account',
      entry: [{ id: '1', changes: [{ field: 'messages', value: {} }, ...onlyTemplates.entry[0].changes] }],
    } as any;
    expect(hasMetaTemplateChanges(onlyTemplates)).toBe(true);
    expect(hasMetaNonTemplateChanges(onlyTemplates)).toBe(false);
    expect(hasMetaNonTemplateChanges(mixed)).toBe(true);
  });

  it('la llave de deduplicación es estable para la misma entrega y distinta para otro evento', () => {
    const payload = metaPayload('message_template_status_update', statusValue('APPROVED')) as any;
    const [a] = parseMetaTemplateEvents(payload);
    const [b] = parseMetaTemplateEvents(payload);
    const [c] = parseMetaTemplateEvents(
      metaPayload('message_template_status_update', statusValue('PAUSED')),
    );
    expect(metaTemplateEventKey(a)).toBe(metaTemplateEventKey(b));
    expect(metaTemplateEventKey(a)).not.toBe(metaTemplateEventKey(c));
  });
});

describe('parseYCloudTemplateEvent', () => {
  const reviewed = (template: Record<string, unknown>) => ({
    id: 'evt-1',
    type: 'whatsapp.template.reviewed' as const,
    createTime: '2026-12-09T10:00:00.000Z',
    whatsappTemplate: { wabaId: '123456789', name: 'recordatorio', language: 'es', ...template },
  });

  it('guarda `status`, no `statusUpdateEvent` (PENDING_DELETION queda DELETED)', () => {
    const event = parseYCloudTemplateEvent(
      reviewed({ status: 'DELETED', statusUpdateEvent: 'PENDING_DELETION', officialTemplateId: '777' }),
    );
    expect(event).toMatchObject({
      provider: 'ycloud',
      kind: 'status',
      status: 'DELETED',
      providerEvent: 'PENDING_DELETION',
      externalId: '777',
      occurredAt: new Date('2026-12-09T10:00:00.000Z'),
    });
  });

  it('rechazada con motivo; FLAGGED es aviso aunque siga APPROVED', () => {
    expect(
      parseYCloudTemplateEvent(reviewed({ status: 'REJECTED', statusUpdateEvent: 'REJECTED', reason: 'SCAM' })),
    ).toMatchObject({ kind: 'status', status: 'REJECTED', rejectionReason: 'SCAM' });
    expect(
      parseYCloudTemplateEvent(reviewed({ status: 'APPROVED', statusUpdateEvent: 'FLAGGED' })),
    ).toMatchObject({ kind: 'notice', notice: 'FLAGGED' });
  });

  it('cambio de categoría', () => {
    const event = parseYCloudTemplateEvent({
      id: 'evt-2',
      type: 'whatsapp.template.category_updated',
      whatsappTemplate: {
        wabaId: '123456789',
        name: 'order_update',
        language: 'en_US',
        previousCategory: 'UTILITY',
        category: 'MARKETING',
      },
    });
    expect(event).toMatchObject({ kind: 'category', category: 'MARKETING', language: 'en_US' });
  });

  it('sin WABA, nombre o estado no hay evento', () => {
    expect(parseYCloudTemplateEvent(reviewed({ wabaId: '' , status: 'APPROVED' }))).toBeNull();
    expect(parseYCloudTemplateEvent(reviewed({}))).toBeNull();
  });
});
