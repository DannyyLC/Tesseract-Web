import { withProviders } from './agent-providers';

describe('withProviders', () => {
  const providers = new Map([
    ['gpt-6-luna', 'openai'],
    ['claude-haiku-5-5', 'anthropic'],
  ]);

  it('agrega el proveedor del modelo y de cada fallback, en el mismo orden', () => {
    const result = withProviders(
      {
        general: {
          model: 'gpt-6-luna',
          fallbacks: ['claude-haiku-5-5', 'gpt-6-luna'],
          system_prompt: 'hola',
        },
      },
      providers,
    );

    expect(result.general).toEqual({
      model: 'gpt-6-luna',
      fallbacks: ['claude-haiku-5-5', 'gpt-6-luna'],
      system_prompt: 'hola',
      provider: 'openai',
      fallback_models: [
        { model: 'claude-haiku-5-5', provider: 'anthropic' },
        { model: 'gpt-6-luna', provider: 'openai' },
      ],
    });
  });

  it('un modelo fuera del catálogo va con proveedor vacío', () => {
    const result = withProviders({ a: { model: 'desconocido', fallbacks: ['otro'] } }, providers);

    expect(result.a).toMatchObject({
      provider: '',
      fallback_models: [{ model: 'otro', provider: '' }],
    });
  });

  it('sin fallbacks manda una lista vacía e ignora entradas que no son texto', () => {
    expect(withProviders({ a: { model: 'gpt-6-luna' } }, providers).a).toMatchObject({
      fallback_models: [],
    });
    expect(
      withProviders({ a: { model: 'gpt-6-luna', fallbacks: [42, '', null] } }, providers).a,
    ).toMatchObject({ fallback_models: [] });
  });

  it('no modifica la config original', () => {
    const agents = { a: { model: 'gpt-6-luna' } };
    withProviders(agents, providers);

    expect(agents).toEqual({ a: { model: 'gpt-6-luna' } });
  });

  it('deja tal cual un agente que no es objeto', () => {
    expect(withProviders({ a: null }, providers)).toEqual({ a: null });
  });
});
