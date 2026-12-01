/**
 * Tokens de un modelo en una ejecución. Los cuatro contadores son disjuntos, como los manda el
 * motor en `usage_by_model` (ver `ModelUsage` en agents.proto): `inputTokens` es la entrada SIN
 * caché. Un motor anterior no manda los de caché: llegan en 0.
 */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface CostCalculation {
  inputCost: number;
  cacheReadCost: number;
  cacheWriteCost: number;
  outputCost: number;
  totalCost: number;
  model: string;
  provider: string;
}

/** `usage_by_model` del motor (JSON con llaves snake_case) → `TokenUsage` por modelo. */
export function toTokenUsageByModel(
  usageByModel: Record<string, unknown>,
): Record<string, TokenUsage> {
  const result: Record<string, TokenUsage> = {};
  for (const [modelName, raw] of Object.entries(usageByModel)) {
    const usage = (raw ?? {}) as Record<string, number | undefined>;
    result[modelName] = {
      inputTokens: usage.input_tokens ?? 0,
      outputTokens: usage.output_tokens ?? 0,
      totalTokens: usage.total_tokens ?? 0,
      cacheReadTokens: usage.cache_read_tokens ?? 0,
      cacheWriteTokens: usage.cache_write_tokens ?? 0,
    };
  }
  return result;
}

/**
 * Costo de un modelo en una ejecución, como se guarda en `credit_transactions.metadata
 * .cost_breakdown` (JSON, snake_case). Las analíticas leen `model` y `cost`; el resto permite
 * auditar y recalcular cada término.
 */
export interface CostBreakdownEntry {
  model: string;
  cost: number;
  input_cost: number;
  cache_read_cost: number;
  cache_write_cost: number;
  output_cost: number;
}

export function costBreakdownEntry(calc: CostCalculation): CostBreakdownEntry {
  return {
    model: calc.model,
    cost: calc.totalCost,
    input_cost: calc.inputCost,
    cache_read_cost: calc.cacheReadCost,
    cache_write_cost: calc.cacheWriteCost,
    output_cost: calc.outputCost,
  };
}
