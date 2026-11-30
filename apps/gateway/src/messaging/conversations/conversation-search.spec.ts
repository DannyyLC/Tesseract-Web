import {
  MAX_SEARCH_LENGTH,
  buildConversationSearchWhere,
  normalizeConversationSearch,
} from './conversation-search';

describe('normalizeConversationSearch', () => {
  it.each([
    ['ausente', undefined],
    ['null', null],
    ['vacío', ''],
    ['solo espacios', '   '],
    ['un carácter', ' a '],
  ])('%s no busca', (_caso, raw) => {
    expect(normalizeConversationSearch(raw)).toBeUndefined();
  });

  it('recorta espacios del borde', () => {
    expect(normalizeConversationSearch('  Juan  ')).toBe('Juan');
  });

  it('corta en el tope de longitud', () => {
    expect(normalizeConversationSearch('x'.repeat(500))).toHaveLength(MAX_SEARCH_LENGTH);
  });
});

describe('buildConversationSearchWhere', () => {
  it('un texto busca en nombre, email, título e id externo, sin campos numéricos', () => {
    const { OR } = buildConversationSearchWhere('juan');

    expect(OR).toEqual(
      expect.arrayContaining([
        { title: { contains: 'juan', mode: 'insensitive' } },
        { endUser: { is: { name: { contains: 'juan', mode: 'insensitive' } } } },
        { endUser: { is: { email: { contains: 'juan', mode: 'insensitive' } } } },
        { endUser: { is: { externalId: { contains: 'juan', mode: 'insensitive' } } } },
        { user: { is: { name: { contains: 'juan', mode: 'insensitive' } } } },
        { user: { is: { email: { contains: 'juan', mode: 'insensitive' } } } },
      ]),
    );
    expect(JSON.stringify(OR)).not.toContain('phoneNumber');
    expect(JSON.stringify(OR)).not.toContain('messengerSenderId');
  });

  it.each([
    ['con espacios', '449 123 4567'],
    ['con lada y el 1 de móvil', '+52 1 449 123 4567'],
    ['con lada sin el 1', '+52 (449) 123-4567'],
  ])('un teléfono %s busca por los últimos 10 dígitos', (_caso, term) => {
    const { OR } = buildConversationSearchWhere(term);

    expect(OR).toEqual(
      expect.arrayContaining([
        { phoneNumberSender: { contains: '4491234567' } },
        { endUser: { is: { phoneNumber: { contains: '4491234567' } } } },
      ]),
    );
  });

  it('un número parcial busca tal cual', () => {
    const { OR } = buildConversationSearchWhere('4491');

    expect(OR).toEqual(
      expect.arrayContaining([
        { phoneNumberSender: { contains: '4491' } },
        { messengerSenderId: { contains: '4491' } },
      ]),
    );
  });

  it('el PSID de Messenger se busca con todos sus dígitos', () => {
    const psid = '24871234567890123';
    const { OR } = buildConversationSearchWhere(psid);

    expect(OR).toContainEqual({ messengerSenderId: { contains: psid } });
  });

  it('un id de conversación la encuentra directo', () => {
    const id = '0B5E2F3A-1C2D-4E5F-8A9B-0C1D2E3F4A5B';
    const { OR } = buildConversationSearchWhere(id);

    expect(OR).toContainEqual({ id: id.toLowerCase() });
  });

  it('un texto que no es uuid no busca por id', () => {
    const { OR } = buildConversationSearchWhere('juan');

    expect(OR?.some((clause) => 'id' in clause)).toBe(false);
  });
});
