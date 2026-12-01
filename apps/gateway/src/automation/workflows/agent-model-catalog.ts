/**
 * Datos del catálogo que viajan al motor en la config de cada agente.
 *
 * El motor elige el conector (OpenAI, Anthropic, Google) por el proveedor que le manda el
 * gateway, sacado del catálogo (`llm_models.provider`), en lugar de adivinarlo por el nombre
 * del modelo; y usa el tope de salida del catálogo cuando el agente no define `max_tokens`.
 * Ver docs/plans/router-proveedores-llm.md (fases 1 y 4).
 *
 * Aditivo: `model` y `fallbacks` siguen viajando igual para el motor anterior. Un modelo que
 * no resuelve en el catálogo va con proveedor vacío y tope 0; el motor decide qué hacer.
 */
import type { ConnectorModelInfo } from '../llm-models/llm-models.service';

/** Lo único que este módulo lee de cada agente de la config (JSON libre del workflow). */
interface AgentModelFields {
  model?: unknown;
  fallbacks?: unknown;
}

export interface FallbackModelWire {
  model: string;
  provider: string;
  max_output_tokens: number;
}

/**
 * Copia de `agentsConfig` con `provider`, `max_output_tokens` y `fallback_models` en cada
 * agente. No modifica la entrada. Lo que no tenga la forma esperada se deja como está.
 */
export function withModelCatalog(
  agentsConfig: Record<string, unknown>,
  catalog: ReadonlyMap<string, ConnectorModelInfo>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const [agentName, agentConfig] of Object.entries(agentsConfig)) {
    if (!agentConfig || typeof agentConfig !== 'object' || Array.isArray(agentConfig)) {
      result[agentName] = agentConfig;
      continue;
    }

    const { model, fallbacks } = agentConfig as AgentModelFields;
    const info = typeof model === 'string' ? catalog.get(model) : undefined;
    const fallbackNames = Array.isArray(fallbacks)
      ? fallbacks.filter((f): f is string => typeof f === 'string' && f !== '')
      : [];

    result[agentName] = {
      ...agentConfig,
      provider: info?.provider ?? '',
      max_output_tokens: info?.maxOutputTokens ?? 0,
      fallback_models: fallbackNames.map((name): FallbackModelWire => {
        const fallback = catalog.get(name);
        return {
          model: name,
          provider: fallback?.provider ?? '',
          max_output_tokens: fallback?.maxOutputTokens ?? 0,
        };
      }),
    };
  }

  return result;
}
