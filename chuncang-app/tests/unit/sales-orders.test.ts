import { describe, expect, it } from 'vitest';
import { pendingBottlesBySpirit, pendingBottlesOf } from '../../src/domain/sales-orders';
import type { Product, SalesOrder, SalesOrderStatus } from '../../src/domain/models';

const products: Product[] = [
  {
    id: 'p1',
    nameZh: '飞天茅台',
    nameEn: 'Feitian Moutai',
    category: 'baijiu',
    bottlesPerCase: 6,
    referencePriceFen: 240_000,
    safetyStockBottles: 12
  },
  {
    id: 'p2',
    nameZh: '奔富 407',
    nameEn: 'Penfolds 407',
    category: 'wine',
    bottlesPerCase: 12,
    referencePriceFen: 60_000,
    safetyStockBottles: 6
  }
];

function order(spiritId: string, cases: number, bottles: number, status: SalesOrderStatus): SalesOrder {
  return {
    id: `o-${spiritId}-${status}-${cases}-${bottles}`,
    spiritId,
    warehouse: 'store',
    averageCostFenAtOrder: 200_000,
    cases,
    bottles,
    unitPriceFen: 250_000,
    revenueFen: 0,
    cogsFen: 0,
    grossProfitFen: 0,
    status,
    createdAt: 0
  };
}

describe('待交付瓶数 SO-U-001 ~ 003', () => {
  it('只有待发货（pending）的销售单计入待交付', () => {
    const orders = [
      order('p1', 1, 0, 'pending'),
      order('p1', 2, 0, 'shipped'),
      order('p1', 1, 0, 'cancelled'),
      order('p1', 1, 0, 'reversed')
    ];
    expect(pendingBottlesOf(orders, products, 'p1')).toBe(6);
  });

  it('按酒品自身件规换算并累加散瓶', () => {
    const orders = [order('p2', 2, 3, 'pending'), order('p2', 0, 4, 'pending')];
    const map = pendingBottlesBySpirit(orders, products);
    expect(map.p2).toBe(31);
    expect(map.p1).toBeUndefined();
  });

  it('没有待发货订单时返回空集合，不影响可售计算', () => {
    expect(pendingBottlesBySpirit([], products)).toEqual({});
    expect(pendingBottlesOf([order('p1', 1, 0, 'shipped')], products, 'p1')).toBe(0);
  });
});
