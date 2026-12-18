import { WorkflowConfigValidator } from './workflow-config.validator';
import { PrismaService } from '@/platform/database/prisma.service';
import { AgentsService } from '../agents/agents.service';

/**
 * Capacidades de los modelos (`supportsTemperature`, `allowedParams`).
 *
 * El motor manda `model_params` tal cual al proveedor, así que esta validación es la
 * única barrera entre un config mal armado y un turno que falla en producción (así se
 * rompió el router de RGM con gpt-6-luna + reasoning_effort).
 */
describe('WorkflowConfigValidator — capacidades del modelo', () => {
  const catalog = [
    {
      modelName: 'gpt-5.6-luna',
      provider: 'openai',
      effectiveTo: null,
      supportsTemperature: true,
      allowedParams: { reasoning_effort: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] },
    },
    {
      modelName: 'gpt-6-luna',
      provider: 'openai',
      effectiveTo: null,
      supportsTemperature: true,
      allowedParams: { reasoning_effort: ['none', 'low', 'medium', 'high'] },
    },
    {
      modelName: 'claude-sonnet-5-5',
      provider: 'anthropic',
      effectiveTo: null,
      supportsTemperature: false,
      allowedParams: {},
    },
  ];

  const build = (rows: unknown[] = catalog) => {
    const prisma = { llmModel: { findMany: jest.fn().mockResolvedValue(rows) } };
    const agentsService = {
      getNodeCatalog: jest.fn().mockResolvedValue({ node_types: { agent: {} } }),
    };
    return new WorkflowConfigValidator(
      prisma as unknown as PrismaService,
      agentsService as unknown as AgentsService,
    );
  };

  // Pipeline mínimo válido: estas pruebas solo miran los modelos.
  const config = (agents: Record<string, unknown>) => ({
    graph: {
      nodes: [{ id: 'agente', type: 'agent', agent: Object.keys(agents)[0] }],
      edges: [
        { from: 'START', to: 'agente' },
        { from: 'agente', to: 'END' },
      ],
    },
    agents,
  });

  it('acepta la configuración actual de RGM (temperature 1 + reasoning_effort none)', async () => {
    const result = await build().collect(
      config({
        general: {
          model: 'gpt-5.6-luna',
          temperature: 1,
          model_params: { reasoning_effort: 'none' },
        },
      }),
    );

    expect(result).toEqual({ valid: true, errors: [] });
  });

  it('rechaza temperature en un modelo que no la acepta', async () => {
    const result = await build().collect(
      config({ default: { model: 'claude-sonnet-5-5', temperature: 0.3 } }),
    );

    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([
      expect.stringContaining('claude-sonnet-5-5 does not accept temperature'),
    ]);
  });

  it('sin temperature, el mismo modelo pasa', async () => {
    const result = await build().collect(config({ default: { model: 'claude-sonnet-5-5' } }));

    expect(result.valid).toBe(true);
  });

  it('rechaza una llave de model_params que el modelo no declara', async () => {
    const result = await build().collect(
      config({
        default: { model: 'claude-sonnet-5-5', model_params: { reasoning_effort: 'none' } },
      }),
    );

    expect(result.errors).toEqual([
      expect.stringContaining('claude-sonnet-5-5 does not accept model_params.reasoning_effort'),
    ]);
  });

  it('rechaza un valor fuera de la lista permitida', async () => {
    const result = await build().collect(
      config({ router: { model: 'gpt-6-luna', model_params: { reasoning_effort: 'turbo' } } }),
    );

    expect(result.errors).toEqual([
      expect.stringContaining('gpt-6-luna does not accept reasoning_effort="turbo"'),
    ]);
  });

  it('un parámetro sin valores en el catálogo no acepta ninguno', async () => {
    // Filas guardadas antes de exigir valores: el editor no puede aceptar uno inventado.
    const result = await build([
      {
        modelName: 'gpt-5.6-luna',
        provider: 'openai',
        effectiveTo: null,
        supportsTemperature: true,
        allowedParams: { reasoning_effort: [] },
      },
    ]).collect(
      config({ default: { model: 'gpt-5.6-luna', model_params: { reasoning_effort: 'turbo' } } }),
    );

    expect(result.errors).toEqual([
      expect.stringContaining('The model catalog lists no values for reasoning_effort'),
    ]);
  });

  it('valida cada fallback con los parámetros del agente', async () => {
    // El fallback se invoca con la misma temperature: si no la acepta, fallaría justo
    // cuando más se necesita.
    const result = await build().collect(
      config({
        default: { model: 'gpt-6-luna', temperature: 1, fallbacks: ['claude-sonnet-5-5'] },
      }),
    );

    expect(result.errors).toEqual([
      expect.stringContaining('claude-sonnet-5-5 does not accept temperature'),
    ]);
  });

  describe('contrato del proveedor', () => {
    const withHaiku = (supportsPromptCache: boolean) => [
      ...catalog,
      {
        modelName: 'claude-haiku-5-5',
        provider: 'anthropic',
        effectiveTo: null,
        supportsTemperature: false,
        supportsPromptCache,
        allowedParams: {},
      },
    ];

    it('acepta prompt_cache en un modelo de Anthropic con caché', async () => {
      const result = await build(withHaiku(true)).collect(
        config({ default: { model: 'claude-haiku-5-5', model_params: { prompt_cache: true } } }),
      );

      expect(result).toEqual({ valid: true, errors: [] });
    });

    it('rechaza prompt_cache si el modelo no tiene caché en el catálogo', async () => {
      const result = await build(withHaiku(false)).collect(
        config({ default: { model: 'claude-haiku-5-5', model_params: { prompt_cache: true } } }),
      );

      expect(result.errors).toEqual([
        expect.stringContaining('claude-haiku-5-5 does not accept model_params.prompt_cache'),
      ]);
    });

    it('rechaza un tipo distinto al del contrato', async () => {
      const result = await build(withHaiku(true)).collect(
        config({ default: { model: 'claude-haiku-5-5', model_params: { prompt_cache: 'true' } } }),
      );

      expect(result.errors).toEqual([
        expect.stringContaining('model_params.prompt_cache must be a boolean'),
      ]);
    });

    it('rechaza un parámetro habilitado en el catálogo que el contrato no declara', async () => {
      // Un allowedParams viejo (anterior a la regla del catálogo) no habilita nada que el
      // conector no sepa mandar.
      const result = await build([
        {
          modelName: 'gpt-6-luna',
          provider: 'openai',
          effectiveTo: null,
          supportsTemperature: true,
          allowedParams: { top_k: [] },
        },
      ]).collect(config({ default: { model: 'gpt-6-luna', model_params: { top_k: '5' } } }));

      expect(result.errors).toEqual([
        expect.stringContaining('gpt-6-luna does not accept model_params.top_k'),
      ]);
    });
  });

  it('rechaza model_params que no sea objeto', async () => {
    const result = await build().collect(
      config({ default: { model: 'gpt-6-luna', model_params: ['reasoning_effort'] } }),
    );

    expect(result.errors).toEqual(['Agent "default": model_params must be an object']);
  });

  it('usa las capacidades de la fila de precio vigente', async () => {
    const result = await build([
      // findMany llega ordenado por effectiveFrom desc: la vigente primero.
      {
        modelName: 'gpt-6-luna',
        provider: 'openai',
        effectiveTo: null,
        supportsTemperature: false,
        allowedParams: {},
      },
      {
        modelName: 'gpt-6-luna',
        provider: 'openai',
        effectiveTo: new Date('2026-01-01'),
        supportsTemperature: true,
        allowedParams: {},
      },
    ]).collect(config({ default: { model: 'gpt-6-luna', temperature: 1 } }));

    expect(result.errors).toEqual([
      expect.stringContaining('gpt-6-luna does not accept temperature'),
    ]);
  });

  it('un modelo inexistente se reporta antes que las capacidades', async () => {
    const result = await build().collect(
      config({ default: { model: 'gpt-luna', temperature: 1 } }),
    );

    expect(result.errors).toEqual([expect.stringContaining('Invalid models: gpt-luna')]);
  });

  describe('todo workflow es un pipeline', () => {
    const agents = { default: { model: 'gpt-6-luna' } };

    it('ignora type y graph.type: los configs que los traen siguen siendo válidos', async () => {
      const legacy = { ...config(agents), type: 'agent' };
      legacy.graph = { ...legacy.graph, type: 'pipeline' } as typeof legacy.graph;

      expect(await build().collect(legacy)).toEqual({ valid: true, errors: [] });
    });

    it('un type distinto ya no se salta la validación', async () => {
      const result = await build().collect({ type: 'otro', graph: {}, agents });

      expect(result.errors).toEqual([
        'Pipeline graph must have a non-empty "nodes" list',
        'Pipeline graph must have a non-empty "edges" list',
      ]);
    });

    it('sin graph es un error', async () => {
      const result = await build().collect({ agents });

      expect(result.errors).toEqual(['Workflow config must have a "graph" object']);
    });
  });
});
