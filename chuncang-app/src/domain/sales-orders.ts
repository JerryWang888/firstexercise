import type { Product, SalesOrder } from './models';

/**
 * 待交付瓶数 = 已下单未发货（status='pending'）的销售单累计瓶数。
 * 纯派生数据：不额外记账，发货时才扣库存，避免同一批货被重复统计。
 */
export function pendingBottlesBySpirit(
  orders: readonly SalesOrder[],
  products: readonly Product[]
): Record<string, number> {
  const perCase = new Map(products.map(product => [product.id, product.bottlesPerCase]));
  const result: Record<string, number> = {};
  for (const order of orders) {
    if (order.status !== 'pending') continue;
    const bottles = order.cases * (perCase.get(order.spiritId) ?? 6) + order.bottles;
    if (bottles <= 0) continue;
    result[order.spiritId] = (result[order.spiritId] ?? 0) + bottles;
  }
  return result;
}

export function pendingBottlesOf(
  orders: readonly SalesOrder[],
  products: readonly Product[],
  spiritId: string
): number {
  return pendingBottlesBySpirit(orders, products)[spiritId] ?? 0;
}
