import { describe, expect, it } from 'vitest';
import { evaluateInventoryAlerts, sortAlerts, transferAdvice } from '../../src/domain/alerts';
import { projectInventory } from '../../src/domain/inventory-projector';
import { issueStock, receiveStock } from '../../src/domain/inventory-commands';
import type { LedgerEntry, Product } from '../../src/domain/models';

const now = Date.UTC(2026, 10, 14, 4, 0, 0);
const DAY = 86_400_000;

const product: Product = {
  id: 'p1',
  nameZh: '水晶剑南春',
  nameEn: 'Crystal Jiannanchun',
  category: 'baijiu',
  bottlesPerCase: 6,
  referencePriceFen: 43_000,
  safetyStockBottles: 12
};

let counter = 0;
const ctx = { now, nextId: () => `a${++counter}` };

function inbound(bottles: number, daysAgo = 10): LedgerEntry {
  counter += 1;
  return {
    id: `i${counter}`,
    spiritId: product.id,
    warehouse: 'store',
    kind: 'in',
    bottlesDelta: bottles,
    costDeltaFen: bottles * 42_000,
    occurredAt: now - daysAgo * DAY
  };
}

function evaluate(entries: LedgerEntry[], demandBottles: Record<string, number> = {}) {
  return evaluateInventoryAlerts({
    products: [product],
    inventory: projectInventory(entries),
    entries,
    demandBottles,
    now
  });
}

describe('动态库存预警 ALT-U-001 ~ 008', () => {
  it('低于安全库存产生 P1 自有库存预警', () => {
    const entries = [inbound(9)];
    const alerts = evaluate(entries);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ kind: 'low', level: 'P1', valueBottles: 9, thresholdBottles: 12 });
  });

  it('补货后低库存预警解除，但滞销仍按“无出库”判断', () => {
    const entries = [inbound(9)];
    expect(evaluate(entries).map(alert => alert.kind)).toEqual(['low']);

    const received = receiveStock(projectInventory(entries), product, {
      warehouse: 'store',
      cases: 2,
      bottles: 0,
      unitCostFen: 43_000
    }, ctx);
    if (!received.ok) throw new Error(received.error.code);

    const after = [...entries, ...received.value];
    const kinds = evaluate(after).map(alert => alert.kind);
    expect(kinds).not.toContain('low');
    // 只有入库、从没出过货，仍应判定为滞销，入库不能清掉滞销预警
    expect(kinds).toContain('slow');
  });

  it('零库存且存在待交付需求才产生 P0', () => {
    const entries = [inbound(6, 5)];
    const sold = issueStock(projectInventory(entries), product, {
      warehouse: 'store',
      cases: 1,
      bottles: 0,
      unitPriceFen: 45_000
    }, ctx);
    if (!sold.ok) throw new Error(sold.error.code);
    const afterSale = [...entries, ...sold.value];

    const withDemand = evaluate(afterSale, { [product.id]: 4 });
    expect(withDemand.map(alert => alert.level)).toContain('P0');

    const withoutDemand = evaluate(afterSale);
    expect(withoutDemand.some(alert => alert.level === 'P0')).toBe(false);
    expect(withoutDemand[0]?.kind).toBe('low');
  });

  it('超储只看库存量，不要求无动销', () => {
    const overstocked = [inbound(40, 60)];
    expect(evaluate(overstocked)[0]).toMatchObject({ kind: 'over', level: 'P2' });

    // 昨天刚出过货，但库存仍是三倍安全库存，依然应报超储
    const recentlySold = [
      ...overstocked,
      {
        id: 'out1',
        spiritId: product.id,
        warehouse: 'store' as const,
        kind: 'out' as const,
        bottlesDelta: -1,
        costDeltaFen: -42_000,
        occurredAt: now - 2 * DAY
      }
    ];
    expect(evaluate(recentlySold).some(alert => alert.kind === 'over')).toBe(true);
  });

  it('盘点差异超过 5% 或 3 件产生 P1', () => {
    const entries: LedgerEntry[] = [
      inbound(24),
      {
        id: 'st1',
        spiritId: product.id,
        warehouse: 'store',
        kind: 'stocktake',
        bottlesDelta: -3,
        costDeltaFen: -126_000,
        occurredAt: now - DAY
      }
    ];
    const alerts = evaluate(entries);
    expect(alerts.some(alert => alert.kind === 'variance' && alert.level === 'P1')).toBe(true);
  });

  it('相同上下文重复求值结果稳定且键唯一', () => {
    const entries = [inbound(9)];
    const first = evaluate(entries);
    const second = evaluate(entries);
    expect(first).toEqual(second);
    expect(new Set(first.map(alert => alert.key)).size).toBe(first.length);
  });

  it('P0 排在 P1 之前', () => {
    const entries = [inbound(0), inbound(9)];
    const sold = issueStock(projectInventory(entries), product, {
      warehouse: 'store',
      cases: 1,
      bottles: 3,
      unitPriceFen: 45_000
    }, ctx);
    if (!sold.ok) throw new Error(sold.error.code);

    const alerts = sortAlerts(evaluate([...entries, ...sold.value], { [product.id]: 2 }));
    expect(alerts[0]?.level).toBe('P0');
  });
});

describe('建议调拨量不得超过来源仓可用量 ALT-U-009', () => {
  it('来源仓为 0 时全部转为采购缺口', () => {
    expect(transferAdvice(7, 0)).toEqual({ needBottles: 7, transferBottles: 0, gapBottles: 7 });
  });

  it('来源仓不足时按可用量调拨，余额列缺口', () => {
    expect(transferAdvice(7, 3)).toEqual({ needBottles: 7, transferBottles: 3, gapBottles: 4 });
  });

  it('来源仓充足时全额调拨，无缺口', () => {
    expect(transferAdvice(7, 20)).toEqual({ needBottles: 7, transferBottles: 7, gapBottles: 0 });
  });

  it('异常输入不产生负数建议', () => {
    expect(transferAdvice(-5, -3)).toEqual({ needBottles: 0, transferBottles: 0, gapBottles: 0 });
  });
});
