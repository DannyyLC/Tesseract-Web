/**
 * Proveedor de cada modelo en la config de agentes que viaja al motor.
 *
 * El motor elige el conector (OpenAI, Anthropic, Google) por el proveedor que le manda el
 * gateway, sacado del catálogo (`llm_models.provider`), en lugar de adivinarlo por el nombre
 * del modelo. Ver docs/plans/router-proveedores-llm.md (Fase 1).
 *
 * Aditivo: `model` y `fallbacks` siguen viajando igual para el motor anterior. Un modelo que
 * no resuelve en el catálogo va con proveedor vacío; el motor decide qué hacer con eso.
 */

/** Lo único que este módulo lee de cada agente de la config (JSON libre del workflow). */
interface AgentModelFields {
  model?: unknown;
  fallbacks?: unknown;
}

export interface FallbackModelWire {
  model: string;
  provider: string;
}

/**
 * Copia de `agentsConfig` con `provider` y `fallback_models` en cada agente.
 * No modifica la entrada. Lo que no tenga la forma esperada se deja como está.
 */
export function withProviders(
  agentsConfig: Record<string, unknown>,
  providers: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const [agentName, agentConfig] of Object.entries(agentsConfig)) {
    if (!agentConfig || typeof agentConfig !== 'object' || Array.isArray(agentConfig)) {
      result[agentName] = agentConfig;
      continue;
    }

    const { model, fallbacks } = agentConfig as AgentModelFields;
    const fallbackNames = Array.isArray(fallbacks)
      ? fallbacks.filter((f): f is string => typeof f === 'string' && f !== '')
      : [];

    result[agentName] = {
      ...agentConfig,
      provider: typeof model === 'string' ? (providers.get(model) ?? '') : '',
      fallback_models: fallbackNames.map(
        (name): FallbackModelWire => ({ model: name, provider: providers.get(name) ?? '' }),
      ),
    };
  }

  return result;
}
