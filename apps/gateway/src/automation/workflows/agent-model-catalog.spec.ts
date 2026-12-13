import { withModelCatalog } from './agent-model-catalog';

describe('withModelCatalog', () => {
  const catalog = new Map([
    ['gpt-6-luna', { provider: 'openai', maxOutputTokens: 128000 }],
    ['claude-haiku-5-5', { provider: 'anthropic', maxOutputTokens: 64000 }],
  ]);

  it('agrega proveedor y tope del modelo y de cada fallback, en el mismo orden', () => {
    const result = withModelCatalog(
      {
        general: {
          model: 'gpt-6-luna',
          fallbacks: ['claude-haiku-5-5', 'gpt-6-luna'],
          system_prompt: 'hola',
        },
      },
      catalog,
    );

    expect(result.general).toEqual({
      model: 'gpt-6-luna',
      fallbacks: ['claude-haiku-5-5', 'gpt-6-luna'],
      system_prompt: 'hola',
      provider: 'openai',
      max_output_tokens: 128000,
      fallback_models: [
        { model: 'claude-haiku-5-5', provider: 'anthropic', max_output_tokens: 64000 },
        { model: 'gpt-6-luna', provider: 'openai', max_output_tokens: 128000 },
      ],
    });
  });

  it('un modelo fuera del catálogo va con proveedor vacío y tope 0', () => {
    const result = withModelCatalog({ a: { model: 'desconocido', fallbacks: ['otro'] } }, catalog);

    expect(result.a).toMatchObject({
      provider: '',
      max_output_tokens: 0,
      fallback_models: [{ model: 'otro', provider: '', max_output_tokens: 0 }],
    });
  });

  it('sin fallbacks manda una lista vacía e ignora entradas que no son texto', () => {
    expect(withModelCatalog({ a: { model: 'gpt-6-luna' } }, catalog).a).toMatchObject({
      fallback_models: [],
    });
    expect(
      withModelCatalog({ a: { model: 'gpt-6-luna', fallbacks: [42, '', null] } }, catalog).a,
    ).toMatchObject({ fallback_models: [] });
  });

  it('no modifica la config original', () => {
    const agents = { a: { model: 'gpt-6-luna' } };
    withModelCatalog(agents, catalog);

    expect(agents).toEqual({ a: { model: 'gpt-6-luna' } });
  });

  it('deja tal cual un agente que no es objeto', () => {
    expect(withModelCatalog({ a: null }, catalog)).toEqual({ a: null });
  });
});
