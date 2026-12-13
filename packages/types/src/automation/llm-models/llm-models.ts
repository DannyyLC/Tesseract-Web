import { allowedParamNames } from './provider-params';

/**
 * Catálogo de modelos LLM (`llm_models`): proveedores con conector y reglas de consistencia
 * de cada fila. Lo usan el gateway (rechaza al guardar) y el panel de super admin (decide
 * qué campos muestra), así que las reglas viven en un solo lugar.
 */

/** Proveedores con conector en el motor de agentes. Un modelo de otro proveedor no se puede ejecutar. */
export const LLM_PROVIDERS = ['openai', 'anthropic', 'google'] as const;

export type LlmProvider = (typeof LLM_PROVIDERS)[number];

export function isLlmProvider(value: unknown): value is LlmProvider {
  return typeof value === 'string' && (LLM_PROVIDERS as readonly string[]).includes(value);
}

/**
 * Precio de escritura en caché según el proveedor:
 * - `required`: el proveedor siempre la cobra aparte (Anthropic, más cara que una entrada
 *   normal).
 * - `optional`: depende del modelo. OpenAI la cobra desde gpt-5.6 (1.25× la entrada) y no en
 *   los anteriores; la caché implícita de Gemini solo descuenta la lectura. Vacío = ese modelo
 *   no la cobra.
 */
export const PROVIDER_CACHE_WRITE_PRICE: Record<LlmProvider, 'required' | 'optional'> = {
  openai: 'optional',
  anthropic: 'required',
  google: 'optional',
};

/** Lo que las reglas leen de una fila del catálogo (ya con los cambios aplicados). */
export interface LlmModelCatalogFields {
  provider: string;
  contextWindow: number;
  maxOutputTokens: number;
  supportsPromptCache: boolean;
  cacheReadPricePer1m: number | null;
  cacheWritePricePer1m: number | null;
  /** `{ "<param>": ["valor", ...] }`: qué parámetros `string` del contrato habilita el modelo. */
  allowedParams: Record<string, string[]>;
}

/**
 * Problemas de consistencia de una fila del catálogo; lista vacía = válida.
 *
 * - Con caché, el precio de lectura es obligatorio, y el de escritura cuando el proveedor
 *   siempre la cobra (`PROVIDER_CACHE_WRITE_PRICE`).
 * - Sin caché, no se guardan precios de caché.
 * - El tope de salida no puede superar la ventana de contexto.
 * - `allowedParams` solo puede habilitar parámetros que el contrato del proveedor declara
 *   (`PROVIDER_PARAMS`): uno que el conector no sabe mandar nunca llegaría al proveedor. Una
 *   capacidad nueva se agrega primero al contrato, en código.
 * - Cada parámetro de `allowedParams` lista al menos un valor: sin lista, el editor no tendría
 *   qué ofrecer y el validador no podría rechazar un valor inventado.
 */
export function llmModelCatalogProblems(fields: LlmModelCatalogFields): string[] {
  const problems: string[] = [];

  if (!isLlmProvider(fields.provider)) {
    problems.push(
      `El proveedor "${fields.provider}" no tiene conector. Proveedores válidos: ${LLM_PROVIDERS.join(', ')}.`,
    );
  }

  if (fields.maxOutputTokens > fields.contextWindow) {
    problems.push(
      `maxOutputTokens (${fields.maxOutputTokens}) no puede superar contextWindow (${fields.contextWindow}).`,
    );
  }

  if (fields.supportsPromptCache) {
    if (fields.cacheReadPricePer1m === null) {
      problems.push('Un modelo con caché necesita cacheReadPricePer1m.');
    }
    if (
      isLlmProvider(fields.provider) &&
      PROVIDER_CACHE_WRITE_PRICE[fields.provider] === 'required' &&
      fields.cacheWritePricePer1m === null
    ) {
      problems.push(`${fields.provider} cobra la escritura en caché: falta cacheWritePricePer1m.`);
    }
  } else if (fields.cacheReadPricePer1m !== null || fields.cacheWritePricePer1m !== null) {
    problems.push('Un modelo sin caché no lleva precios de caché.');
  }

  if (isLlmProvider(fields.provider)) {
    const known = new Set(allowedParamNames(fields.provider));
    const unknown = Object.keys(fields.allowedParams).filter((name) => !known.has(name));
    if (unknown.length > 0) {
      problems.push(
        `allowedParams: ${unknown.join(', ')} no está en el contrato de ${fields.provider}. ` +
          `Parámetros disponibles: ${Array.from(known).join(', ') || 'ninguno'}.`,
      );
    }
  }

  const withoutValues = Object.entries(fields.allowedParams)
    .filter(([, values]) => values.length === 0)
    .map(([name]) => name);
  if (withoutValues.length > 0) {
    problems.push(
      `allowedParams: ${withoutValues.join(', ')} no tiene valores. Lista los que acepta el ` +
        'modelo, p. ej. reasoning_effort: none, low, medium, high.',
    );
  }

  return problems;
}
