import { describe, expect, it } from 'vitest';
import { demoProducts } from '../../src/data/demo';
import { buildSeedLedger } from '../../src/data/demo-ledger';

const NOW = Date.UTC(2026, 11, 20, 3, 0, 0);

describe('演示商品参考价 DAT-PRICE', () => {
  it('参考售价按“分”存储，没有 10 元以下的酒品', () => {
    const prices = demoProducts.map(product => product.referencePriceFen).sort((a, b) => a - b);
    expect(prices.length).toBeGreaterThan(100);
    expect(prices[0]).toBeGreaterThanOrEqual(1000);
    const median = prices[Math.floor(prices.length / 2)] ?? 0;
    expect(median).toBeGreaterThanOrEqual(3000);
  });

  it('参考售价不低于入库成本，演示出单不会默认亏本', () => {
    const entries = buildSeedLedger(demoProducts, NOW);
    const costBySpirit = new Map<string, number>();
    for (const entry of entries) {
      if (entry.kind !== 'in' || entry.bottlesDelta <= 0) continue;
      const unitCost = Math.round(Math.abs(entry.costDeltaFen) / entry.bottlesDelta);
      if (unitCost <= 0) continue;
      const previous = costBySpirit.get(entry.spiritId) ?? 0;
      costBySpirit.set(entry.spiritId, Math.max(previous, unitCost));
    }
    const losers = demoProducts.filter(product => {
      const cost = costBySpirit.get(product.id);
      return cost !== undefined && product.referencePriceFen < cost;
    });
    expect(losers.map(product => product.nameZh)).toEqual([]);
  });
});
