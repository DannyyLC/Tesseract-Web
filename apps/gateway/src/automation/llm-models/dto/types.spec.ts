import { costBreakdownEntry, toTokenUsageByModel } from './types';

describe('toTokenUsageByModel', () => {
  it('convierte el usage_by_model del motor, con caché', () => {
    expect(
      toTokenUsageByModel({
        'claude-haiku-5-5': {
          input_tokens: 100,
          output_tokens: 20,
          total_tokens: 1020,
          cache_read_tokens: 800,
          cache_write_tokens: 100,
        },
      }),
    ).toEqual({
      'claude-haiku-5-5': {
        inputTokens: 100,
        outputTokens: 20,
        totalTokens: 1020,
        cacheReadTokens: 800,
        cacheWriteTokens: 100,
      },
    });
  });

  it('un motor anterior no manda la caché: queda en 0', () => {
    expect(toTokenUsageByModel({ m: { input_tokens: 5, output_tokens: 1 } })).toEqual({
      m: {
        inputTokens: 5,
        outputTokens: 1,
        totalTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    });
  });
});

describe('costBreakdownEntry', () => {
  it('conserva model y cost (los leen las analíticas) y agrega cada término', () => {
    expect(
      costBreakdownEntry({
        model: 'm',
        provider: 'p',
        inputCost: 1,
        cacheReadCost: 2,
        cacheWriteCost: 3,
        outputCost: 4,
        totalCost: 10,
      }),
    ).toEqual({
      model: 'm',
      cost: 10,
      input_cost: 1,
      cache_read_cost: 2,
      cache_write_cost: 3,
      output_cost: 4,
    });
  });
});
