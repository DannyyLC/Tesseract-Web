import type { LlmProvider } from './llm-models';

/**
 * Contrato de parámetros de cada proveedor: qué se le puede configurar a un agente en
 * `model_params` según el proveedor de su modelo. Es el espejo de los mensajes
 * `OpenAIParams`, `AnthropicParams` y `GoogleParams` de
 * `packages/contracts/proto/agents/v1/agents.proto` (una prueba del gateway exige que
 * coincidan). Una capacidad nueva de un proveedor se agrega aquí y en el proto.
 *
 * El contrato dice qué EXISTE; el catálogo (`llm_models`) dice qué acepta cada modelo:
 * - `string`: el modelo lo habilita en `allowedParams`, con la lista de valores que acepta
 *   (al menos uno: todos los parámetros `string` del contrato son de opciones fijas).
 * - `boolean` con `requires: 'promptCache'`: lo habilita `supportsPromptCache`.
 */

export type ProviderParamType = 'string' | 'boolean';

export interface ProviderParamSpec {
  type: ProviderParamType;
  /** Capacidad del modelo que lo habilita en lugar de `allowedParams`. */
  requires?: 'promptCache';
}

export const PROVIDER_PARAMS: Record<LlmProvider, Record<string, ProviderParamSpec>> = {
  openai: {
    reasoning_effort: { type: 'string' },
    verbosity: { type: 'string' },
  },
  anthropic: {
    // Ausente = apagada. Se enciende por agente.
    prompt_cache: { type: 'boolean', requires: 'promptCache' },
  },
  google: {
    thinking_level: { type: 'string' },
  },
};

/** Lo que las reglas leen del modelo en el catálogo. */
export interface ModelParamCapabilities {
  provider: string;
  allowedParams: Record<string, string[]>;
  supportsPromptCache: boolean;
}

/** Un parámetro que el modelo acepta. `values` solo aplica a `string`: los únicos valores válidos. */
export interface AcceptedModelParam {
  name: string;
  type: ProviderParamType;
  values: string[];
}

function specsOf(provider: string): Record<string, ProviderParamSpec> {
  return (PROVIDER_PARAMS as Record<string, Record<string, ProviderParamSpec>>)[provider] ?? {};
}

/**
 * Los parámetros que acepta un modelo: los del contrato de su proveedor que el catálogo le
 * habilita. Un proveedor sin contrato no acepta ninguno.
 */
export function acceptedModelParams(model: ModelParamCapabilities): AcceptedModelParam[] {
  const accepted: AcceptedModelParam[] = [];

  for (const [name, spec] of Object.entries(specsOf(model.provider))) {
    if (spec.requires === 'promptCache') {
      if (model.supportsPromptCache) accepted.push({ name, type: spec.type, values: [] });
      continue;
    }
    const values = model.allowedParams[name];
    if (values) accepted.push({ name, type: spec.type, values });
  }

  return accepted;
}

/** Por qué un parámetro de un agente no vale para su modelo. */
export type ModelParamProblem =
  | { param: string; reason: 'not-accepted'; accepted: string[] }
  | { param: string; reason: 'wrong-type'; expected: ProviderParamType }
  | { param: string; reason: 'value-not-allowed'; allowed: string[] };

/**
 * Problemas de los `model_params` de un agente frente a su modelo; lista vacía = válidos.
 * Un parámetro que el modelo no acepta se rechaza aunque exista en otro proveedor: al motor
 * solo deben llegar parámetros que el conector del proveedor sabe mandar.
 */
export function modelParamProblems(
  model: ModelParamCapabilities,
  params: Record<string, unknown>,
): ModelParamProblem[] {
  const accepted = new Map(acceptedModelParams(model).map((p) => [p.name, p]));
  const problems: ModelParamProblem[] = [];

  for (const [param, value] of Object.entries(params)) {
    const spec = accepted.get(param);
    if (!spec) {
      problems.push({ param, reason: 'not-accepted', accepted: Array.from(accepted.keys()) });
    } else if (typeof value !== spec.type) {
      problems.push({ param, reason: 'wrong-type', expected: spec.type });
    } else if (spec.type === 'string' && !spec.values.includes(value as string)) {
      problems.push({ param, reason: 'value-not-allowed', allowed: spec.values });
    }
  }

  return problems;
}

/**
 * `model_params` → parámetros del proveedor para el proto: solo los que el contrato del
 * proveedor declara y con el tipo correcto. Lo demás se descarta (el validador ya lo rechazó
 * al guardar; esto cubre configs guardadas antes de la regla).
 */
export function toProviderParams(
  provider: string,
  params: Record<string, unknown>,
): Record<string, string | boolean> {
  const result: Record<string, string | boolean> = {};
  for (const [name, spec] of Object.entries(specsOf(provider))) {
    const value = params[name];
    if (typeof value === spec.type) result[name] = value as string | boolean;
  }
  return result;
}

/** Parámetros `string` del contrato de un proveedor: los únicos que `allowedParams` puede nombrar. */
export function allowedParamNames(provider: string): string[] {
  return Object.entries(specsOf(provider))
    .filter(([, spec]) => spec.type === 'string' && spec.requires === undefined)
    .map(([name]) => name);
}
