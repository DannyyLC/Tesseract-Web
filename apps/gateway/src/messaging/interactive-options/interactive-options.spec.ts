import {
  DEFAULT_OPTIONS_BODY,
  extractOptions,
  planInteractive,
  renderOptionsAsText,
  resolveAssistantOutput,
} from './interactive-options';

describe('extractOptions', () => {
  it('sin bloque devuelve el texto intacto', () => {
    expect(extractOptions('Hola, ¿en qué le ayudo?')).toEqual({
      body: 'Hola, ¿en qué le ayudo?',
      options: [],
    });
  });

  it('separa el texto de las opciones', () => {
    const { body, options } = extractOptions(
      '¿Qué desea hacer?\n[[opciones: Agendar cita || Ver precios || Hablar con asesor]]',
    );
    expect(body).toBe('¿Qué desea hacer?');
    expect(options).toEqual([
      { id: 'opt_1', title: 'Agendar cita' },
      { id: 'opt_2', title: 'Ver precios' },
      { id: 'opt_3', title: 'Hablar con asesor' },
    ]);
  });

  it('lee la descripción después de ::', () => {
    const { options } = extractOptions(
      '[[opciones: Mantenimiento 20,000 km :: Incluye frenos y suspensión || Afinación]]',
    );
    expect(options).toEqual([
      { id: 'opt_1', title: 'Mantenimiento 20,000 km', description: 'Incluye frenos y suspensión' },
      { id: 'opt_2', title: 'Afinación' },
    ]);
  });

  it('un | o un : sueltos son texto de la opción, no separadores', () => {
    const { options } = extractOptions('[[opciones: Cita 10:30 || Lun | Mar :: de 9:00 a 18:00]]');
    expect(options).toEqual([
      { id: 'opt_1', title: 'Cita 10:30' },
      { id: 'opt_2', title: 'Lun | Mar', description: 'de 9:00 a 18:00' },
    ]);
  });

  it('solo el primer :: separa; el resto queda en la descripción', () => {
    const { options } = extractOptions('[[opciones: A :: uno :: dos]]');
    expect(options).toEqual([{ id: 'opt_1', title: 'A', description: 'uno :: dos' }]);
  });

  it('acepta [[options:]] y mayúsculas', () => {
    expect(extractOptions('[[Options: Yes || No]]').options.map((o) => o.title)).toEqual([
      'Yes',
      'No',
    ]);
  });

  it('quita opciones vacías y repetidas', () => {
    const { options } = extractOptions('[[opciones: Sí ||  || sí || No]]');
    expect(options.map((o) => o.title)).toEqual(['Sí', 'No']);
  });

  it('un bloque sin cerrar llega hasta el final y no se muestra', () => {
    const { body, options } = extractOptions('Elija:\n[[opciones: Uno || Dos');
    expect(body).toBe('Elija:');
    expect(options.map((o) => o.title)).toEqual(['Uno', 'Dos']);
  });

  it('con varios bloques cuenta el último y quita todos', () => {
    const { body, options } = extractOptions('[[opciones: A]] Texto [[opciones: B || C]]');
    expect(body).toBe('Texto');
    expect(options.map((o) => o.title)).toEqual(['B', 'C']);
  });

  it('un bloque vacío se quita sin dejar opciones', () => {
    expect(extractOptions('Hola [[opciones: ]]')).toEqual({ body: 'Hola', options: [] });
  });
});

describe('planInteractive', () => {
  const opts = (...titles: string[]) => titles.map((title, i) => ({ id: `opt_${i + 1}`, title }));

  it('1 a 3 opciones cortas van como botones, sin descripción', () => {
    const plan = planInteractive('¿Qué hacemos?', [
      { id: 'opt_1', title: 'Sí', description: 'se descarta' },
      { id: 'opt_2', title: 'No' },
    ]);
    expect(plan).toEqual({
      kind: 'buttons',
      body: '¿Qué hacemos?',
      options: [
        { id: 'opt_1', title: 'Sí' },
        { id: 'opt_2', title: 'No' },
      ],
    });
  });

  it('4 a 10 opciones van como lista', () => {
    expect(planInteractive('x', opts('A', 'B', 'C', 'D'))?.kind).toBe('list');
  });

  it('pocas opciones pero un título de más de 20 caracteres va como lista', () => {
    expect(planInteractive('x', opts('Hablar con un asesor ya'))?.kind).toBe('list');
  });

  it('más de 10 opciones no caben', () => {
    expect(planInteractive('x', opts(...'ABCDEFGHIJK'.split('')))).toBeNull();
  });

  it('un título de más de 24 caracteres no cabe ni en lista', () => {
    expect(planInteractive('x', opts('Mantenimiento mayor de 40,000 km'))).toBeNull();
  });

  it('una descripción de más de 72 caracteres no cabe', () => {
    expect(
      planInteractive('x', [
        { id: 'opt_1', title: 'A', description: 'd'.repeat(73) },
        ...opts('B', 'C', 'D'),
      ]),
    ).toBeNull();
  });

  it('un cuerpo de más de 1024 caracteres no cabe', () => {
    expect(planInteractive('x'.repeat(1025), opts('A'))).toBeNull();
  });

  it('sin cuerpo usa uno por defecto: WhatsApp no acepta cuerpo vacío', () => {
    expect(planInteractive('', opts('A'))?.body).toBe(DEFAULT_OPTIONS_BODY);
  });
});

describe('renderOptionsAsText', () => {
  it('numera las opciones debajo del texto', () => {
    expect(
      renderOptionsAsText('Elija:', [
        { id: 'opt_1', title: 'A', description: 'uno' },
        { id: 'opt_2', title: 'B' },
      ]),
    ).toBe('Elija:\n\n1. A — uno\n2. B');
  });
});

describe('resolveAssistantOutput', () => {
  const raw = '¿Qué desea?\n[[opciones: Agendar || Precios]]';

  it('con permiso: guarda el texto numerado y manda botones', () => {
    expect(resolveAssistantOutput(raw, { interactiveAllowed: true })).toEqual({
      content: '¿Qué desea?\n\n1. Agendar\n2. Precios',
      interactive: {
        kind: 'buttons',
        body: '¿Qué desea?',
        options: [
          { id: 'opt_1', title: 'Agendar' },
          { id: 'opt_2', title: 'Precios' },
        ],
      },
    });
  });

  it('sin permiso: solo texto numerado, nunca la marca cruda', () => {
    expect(resolveAssistantOutput(raw, { interactiveAllowed: false })).toEqual({
      content: '¿Qué desea?\n\n1. Agendar\n2. Precios',
    });
  });

  it('con permiso pero opciones que no caben: texto numerado', () => {
    const many = `x [[opciones: ${'ABCDEFGHIJK'.split('').join(' || ')}]]`;
    expect(resolveAssistantOutput(many, { interactiveAllowed: true }).interactive).toBeUndefined();
  });

  it('sin bloque no cambia nada', () => {
    expect(resolveAssistantOutput('Hola', { interactiveAllowed: true })).toEqual({
      content: 'Hola',
    });
  });
});
