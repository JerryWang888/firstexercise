import type { Category, Product } from '../domain/models';

const DAYS = 360;

const VOLATILITY: Record<Category, number> = {
  baijiu: 0.006,
  wine: 0.01,
  whisky: 0.009,
  beer: 0.015
};

function hash(text: string): number {
  let value = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    value ^= text.charCodeAt(i);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 确定性的 360 日批价序列，最后一天收敛到当前参考价。 */
export function priceSeries(product: Product): number[] {
  if (product.priceSeriesFen && product.priceSeriesFen.length > 1) return product.priceSeriesFen;
  const next = random(hash(product.id));
  const target = product.referencePriceFen;
  const volatility = VOLATILITY[product.category] * target;
  let value = target * (0.86 + next() * 0.08);
  const drift = (target - value) / DAYS;
  const series: number[] = [];
  for (let i = 0; i < DAYS; i += 1) {
    value += drift + (next() - 0.5) * 2 * volatility;
    series.push(Math.max(1, value));
  }
  const factor = target / (series[DAYS - 1] ?? target);
  return series.map(item => Math.max(1, Math.round(item * factor)));
}

export function marketSeries(products: readonly Product[]): Record<string, number[]> {
  const result: Record<string, number[]> = {};
  for (const product of products) result[product.id] = priceSeries(product);
  return result;
}

export function dailyChange(series: readonly number[]): number {
  if (series.length < 2) return 0;
  const last = series[series.length - 1] ?? 0;
  const prev = series[series.length - 2] ?? last;
  if (prev === 0) return 0;
  return ((last - prev) / prev) * 100;
}
