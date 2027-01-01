import { describe, expect, it, beforeEach } from 'vitest';
import {
  adjustStock,
  arriveFromTransit,
  issueStock,
  receiveStock,
  resolveReverseMode,
  reverseEntry,
  transferStock
} from '../../src/domain/inventory-commands';
import { projectInventory } from '../../src/domain/inventory-projector';
import { bottlesFrom } from '../../src/domain/quantity';
import type { LedgerEntry, Product, SellableWarehouse } from '../../src/domain/models';

const product: Product = {
  id: 'p1',
  nameZh: '飞天茅台',
  nameEn: 'Feitian Moutai',
  category: 'baijiu',
  bottlesPerCase: 6,
  referencePriceFen: 240_000,
  safetyStockBottles: 12
};

let seq = 0;
let idCounter = 0;
const ctx = {
  now: Date.UTC(2026, 0, 1, 4, 0, 0),
  nextId: () => `e${++idCounter}`
};

beforeEach(() => {
  seq = 0;
  idCounter = 0;
});

function entry(partial: Partial<LedgerEntry> & Pick<LedgerEntry, 'bottlesDelta' | 'costDeltaFen'>): LedgerEntry {
  seq += 1;
  return {
    id: `seed${seq}`,
    seq,
    spiritId: product.id,
    warehouse: 'store',
    kind: 'in',
    occurredAt: ctx.now,
    ...partial
  };
}

function seeded(): LedgerEntry[] {
  return [entry({ bottlesDelta: 28, costDeltaFen: 6_020_000 })];
}

function inv(entries: LedgerEntry[]) {
  return projectInventory(entries);
}

describe('数量与件瓶换算 INV-U-001 / 002', () => {
  it('按酒品自身件规换算，不固定 6 瓶', () => {
    expect(bottlesFrom({ cases: 1, bottles: 3 }, 6)).toBe(9);
    expect(bottlesFrom({ cases: 2, bottles: 0 }, 12)).toBe(24);
  });

  it('拒绝负数与小数瓶', () => {
    expect(bottlesFrom({ cases: 0, bottles: -1 }, 6)).toBeNull();
    expect(bottlesFrom({ cases: 0, bottles: 1.5 }, 6)).toBeNull();
  });
});

describe('入库与移动加权成本 INV-U-003 / 004', () => {
  it('自定义进价驱动加权成本，不被默认成本覆盖', () => {
    const result = receiveStock(
      inv(seeded()),
      product,
      { warehouse: 'store', cases: 1, bottles: 0, unitCostFen: 220_000 },
      ctx
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const [received] = result.value;
    expect(received?.bottlesDelta).toBe(6);
    expect(received?.costDeltaFen).toBe(1_320_000);

    const projection = inv([...seeded(), ...result.value]);
    const stock = projection.spirits[product.id]!;
    expect(stock.totalBottles).toBe(34);
    expect(stock.remainingCostFen).toBe(7_340_000);
    expect(stock.averageCostFen).toBe(215_882);
  });

  it('多次不同价格入库后剩余成本总额守恒', () => {
    const first = receiveStock(
      inv(seeded()),
      product,
      { warehouse: 'store', cases: 1, bottles: 0, unitCostFen: 220_000 },
      ctx
    );
    if (!first.ok) throw new Error(first.error.code);
    const afterFirst = [...seeded(), ...first.value];

    const second = receiveStock(
      inv(afterFirst),
      product,
      { warehouse: 'warehouse', cases: 0, bottles: 4, unitCostFen: 230_000 },
      ctx
    );
    if (!second.ok) throw new Error(second.error.code);

    const stock = inv([...afterFirst, ...second.value]).spirits[product.id]!;
    expect(stock.totalBottles).toBe(38);
    expect(stock.remainingCostFen).toBe(8_260_000);
    expect(stock.byWarehouse.warehouse).toBe(4);
  });

  it('拒绝零数量与负进价', () => {
    const zero = receiveStock(
      inv(seeded()),
      product,
      { warehouse: 'store', cases: 0, bottles: 0, unitCostFen: 100 },
      ctx
    );
    expect(zero.ok).toBe(false);

    const negative = receiveStock(
      inv(seeded()),
      product,
      { warehouse: 'store', cases: 1, bottles: 0, unitCostFen: -1 },
      ctx
    );
    expect(negative.ok).toBe(false);
  });
});

describe('出库成本与毛利 INV-U-005 / 006', () => {
  function afterReceive() {
    const received = receiveStock(
      inv(seeded()),
      product,
      { warehouse: 'store', cases: 1, bottles: 0, unitCostFen: 220_000 },
      ctx
    );
    if (!received.ok) throw new Error(received.error.code);
    return [...seeded(), ...received.value];
  }

  it('部分出库按剩余成本等比例结转，毛利固定为独立预期值', () => {
    const entries = afterReceive();
    const result = issueStock(
      inv(entries),
      product,
      { warehouse: 'store', cases: 1, bottles: 0, unitPriceFen: 240_000 },
      ctx
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const [issued] = result.value;
    expect(issued?.bottlesDelta).toBe(-6);
    expect(issued?.cogsFen).toBe(1_295_294);
    expect(issued?.grossProfitFen).toBe(144_706);

    const stock = inv([...entries, ...result.value]).spirits[product.id]!;
    expect(stock.totalBottles).toBe(28);
    expect(stock.remainingCostFen).toBe(6_044_706);
  });

  it('全部出库后剩余成本为 0，且历史毛利不被后续入库改写', () => {
    const entries = afterReceive();
    const sold = issueStock(
      inv(entries),
      product,
      { warehouse: 'store', cases: 0, bottles: 34, unitPriceFen: 240_000 },
      ctx
    );
    if (!sold.ok) throw new Error(sold.error.code);

    const afterSale = [...entries, ...sold.value];
    expect(inv(afterSale).spirits[product.id]!.remainingCostFen).toBe(0);

    const cogsBefore = sold.value[0]!.cogsFen;
    const restock = receiveStock(
      inv(afterSale),
      product,
      { warehouse: 'store', cases: 1, bottles: 0, unitCostFen: 260_000 },
      ctx
    );
    if (!restock.ok) throw new Error(restock.error.code);

    expect(inv([...afterSale, ...restock.value]).spirits[product.id]!.remainingCostFen).toBe(1_560_000);
    expect(sold.value[0]!.cogsFen).toBe(cogsBefore);
  });

  it('库存不足时拒绝出库且不产生流水', () => {
    const entries = seeded();
    const result = issueStock(
      inv(entries),
      product,
      { warehouse: 'store', cases: 5, bottles: 0, unitPriceFen: 240_000 },
      ctx
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('INSUFFICIENT_STOCK');
  });

  it('从在途仓出库被拒绝', () => {
    const entries = seeded();
    const result = issueStock(
      inv(entries),
      product,
      { warehouse: 'transit' as SellableWarehouse, cases: 0, bottles: 1, unitPriceFen: 240_000 },
      ctx
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('WAREHOUSE_NOT_SELLABLE');
  });
});

describe('调拨与盘点 INV-U-009 / 010', () => {
  it('调拨生成同组两腿流水，总瓶数与总成本不变', () => {
    const entries = seeded();
    const result = transferStock(
      inv(entries),
      product,
      { from: 'store', to: 'warehouse', cases: 1, bottles: 2 },
      ctx
    );
    if (!result.ok) throw new Error(result.error.code);

    expect(result.value).toHaveLength(2);
    expect(new Set(result.value.map(e => e.transferId)).size).toBe(1);
    expect(result.value.map(e => e.bottlesDelta).sort()).toEqual([-8, 8]);

    const stock = inv([...entries, ...result.value]).spirits[product.id]!;
    expect(stock.totalBottles).toBe(28);
    expect(stock.remainingCostFen).toBe(6_020_000);
    expect(stock.byWarehouse.store).toBe(20);
    expect(stock.byWarehouse.warehouse).toBe(8);
  });

  it('调拨目标与来源相同或数量不足被拒绝', () => {
    const entries = seeded();
    expect(
      transferStock(inv(entries), product, { from: 'store', to: 'store', cases: 0, bottles: 1 }, ctx).ok
    ).toBe(false);
    expect(
      transferStock(inv(entries), product, { from: 'store', to: 'warehouse', cases: 6, bottles: 0 }, ctx).ok
    ).toBe(false);
  });

  it('盘点只调整目标仓位，并按比例结转差异成本', () => {
    const entries = seeded();
    const result = adjustStock(
      inv(entries),
      product,
      { warehouse: 'store', kind: 'stocktake', physicalBottles: 25 },
      ctx
    );
    if (!result.ok) throw new Error(result.error.code);

    const [diff] = result.value;
    expect(diff?.bottlesDelta).toBe(-3);
    expect(diff?.costDeltaFen).toBe(-645_000);

    const stock = inv([...entries, ...result.value]).spirits[product.id]!;
    expect(stock.byWarehouse.store).toBe(25);
    expect(stock.byWarehouse.warehouse).toBe(0);
    expect(stock.remainingCostFen).toBe(5_375_000);
  });

  it('盘盈按当前平均成本补入成本', () => {
    const entries = seeded();
    const result = adjustStock(
      inv(entries),
      product,
      { warehouse: 'warehouse', kind: 'stocktake', physicalBottles: 4 },
      ctx
    );
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value[0]?.bottlesDelta).toBe(4);
    expect(result.value[0]?.costDeltaFen).toBe(860_000);
  });
});

describe('撤销与红冲 INV-U-012 ~ 015', () => {
  function sold() {
    const entries = seeded();
    const result = issueStock(
      inv(entries),
      product,
      { warehouse: 'store', cases: 1, bottles: 0, unitPriceFen: 240_000 },
      ctx
    );
    if (!result.ok) throw new Error(result.error.code);
    return [...entries, ...result.value];
  }

  it('60 秒内为撤销，超过为红冲', () => {
    const entries = sold();
    const original = entries[1]!;
    expect(resolveReverseMode(original.occurredAt, original.occurredAt + 60_000)).toBe('undo');
    expect(resolveReverseMode(original.occurredAt, original.occurredAt + 60_001)).toBe('reversal');
  });

  it('撤销生成反向流水并完全恢复库存与成本', () => {
    const entries = sold();
    const original = entries[1]!;
    const result = reverseEntry(inv(entries), entries, original.id, 'undo', ctx);
    if (!result.ok) throw new Error(result.error.code);

    const [reversed] = result.value;
    expect(reversed?.reversesEntryId).toBe(original.id);
    expect(reversed?.bottlesDelta).toBe(6);
    expect(reversed?.costDeltaFen).toBe(original.cogsFen);

    const stock = inv([...entries, ...result.value]).spirits[product.id]!;
    expect(stock.totalBottles).toBe(28);
    expect(stock.remainingCostFen).toBe(6_020_000);
  });

  it('重复撤销被拒绝，原流水与反向流水都保留', () => {
    const entries = sold();
    const original = entries[1]!;
    const first = reverseEntry(inv(entries), entries, original.id, 'undo', ctx);
    if (!first.ok) throw new Error(first.error.code);
    const withUndo = [...entries, ...first.value];

    const second = reverseEntry(inv(withUndo), withUndo, original.id, 'reversal', ctx);
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error.code).toBe('ALREADY_REVERSED');
  });

  it('撤销调拨时两腿同时反向', () => {
    const entries = seeded();
    const transfer = transferStock(
      inv(entries),
      product,
      { from: 'store', to: 'warehouse', cases: 1, bottles: 0 },
      ctx
    );
    if (!transfer.ok) throw new Error(transfer.error.code);
    const withTransfer = [...entries, ...transfer.value];
    const outLeg = transfer.value[0]!;

    const result = reverseEntry(inv(withTransfer), withTransfer, outLeg.id, 'undo', ctx);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value).toHaveLength(2);

    const stock = inv([...withTransfer, ...result.value]).spirits[product.id]!;
    expect(stock.byWarehouse.store).toBe(28);
    expect(stock.byWarehouse.warehouse).toBe(0);
    expect(stock.remainingCostFen).toBe(6_020_000);
  });

  it('撤销后投影不存在陈旧索引，所有读取来自同一次重放', () => {
    const entries = sold();
    const original = entries[1]!;
    const undone = reverseEntry(inv(entries), entries, original.id, 'undo', ctx);
    if (!undone.ok) throw new Error(undone.error.code);
    const all = [...entries, ...undone.value];

    const a = projectInventory(all);
    const b = projectInventory([...all]);
    expect(a).toEqual(b);
    expect(a.spirits[product.id]!.totalBottles).toBe(28);
  });
});

describe('流水重放 INV-U-016 ~ 018', () => {
  it('重放结果与输入顺序无关，只由序列决定', () => {
    const entries = seeded();
    const received = receiveStock(
      inv(entries),
      product,
      { warehouse: 'store', cases: 1, bottles: 0, unitCostFen: 220_000 },
      ctx
    );
    if (!received.ok) throw new Error(received.error.code);
    const all = [...entries, ...received.value];

    expect(projectInventory(all)).toEqual(projectInventory([...all].reverse()));
  });

  it('平均成本始终由剩余成本总额派生，不出现分币尾差', () => {
    const entries = seeded();
    for (let i = 0; i < 7; i += 1) {
      const r = issueStock(
        inv(entries),
        product,
        { warehouse: 'store', cases: 0, bottles: 1, unitPriceFen: 250_000 },
        ctx
      );
      if (!r.ok) throw new Error(r.error.code);
      entries.push(...r.value);
    }
    const stock = inv(entries).spirits[product.id]!;
    expect(stock.totalBottles).toBe(21);
    expect(stock.remainingCostFen).toBe(4_515_000);
    expect(stock.averageCostFen).toBe(215_000);
  });
});

describe('在途仓 INV-U-019 ~ 023', () => {
  function withTransit(unitCostFen: number): LedgerEntry[] {
    const entries = seeded();
    const received = receiveStock(
      inv(entries),
      product,
      { warehouse: 'transit', cases: 1, bottles: 0, unitCostFen },
      ctx
    );
    if (!received.ok) throw new Error(received.error.code);
    return [...entries, ...received.value];
  }

  it('在途入库只增加在途数量与在途成本，不动可售库存与均价', () => {
    const stock = inv(withTransit(200_000)).spirits[product.id]!;
    expect(stock.inTransit).toBe(6);
    expect(stock.inTransitCostFen).toBe(1_200_000);
    expect(stock.totalBottles).toBe(28);
    expect(stock.remainingCostFen).toBe(6_020_000);
    expect(stock.averageCostFen).toBe(215_000);
  });

  it('在途到货：在途清零、目标仓增加，成本按在途均价结转', () => {
    const entries = withTransit(200_000);
    const arrived = arriveFromTransit(inv(entries), product, { to: 'store', cases: 0, bottles: 6 }, ctx);
    if (!arrived.ok) throw new Error(arrived.error.code);
    const stock = inv([...entries, ...arrived.value]).spirits[product.id]!;
    expect(stock.inTransit).toBe(0);
    expect(stock.inTransitCostFen).toBe(0);
    expect(stock.totalBottles).toBe(34);
    expect(stock.byWarehouse.store).toBe(34);
    expect(stock.remainingCostFen).toBe(7_220_000);
    expect(stock.averageCostFen).toBe(212_353);
  });

  it('在途数量不足时拒绝到货，不产生任何流水', () => {
    const entries = withTransit(200_000);
    const arrived = arriveFromTransit(inv(entries), product, { to: 'warehouse', cases: 2, bottles: 0 }, ctx);
    expect(arrived.ok).toBe(false);
    if (arrived.ok) return;
    expect(arrived.error.code).toBe('INSUFFICIENT_STOCK');
  });

  it('在途没有录入成本时按可售均价结转，不凭空变成 0 成本', () => {
    const entries = withTransit(0);
    const arrived = arriveFromTransit(inv(entries), product, { to: 'store', cases: 0, bottles: 6 }, ctx);
    if (!arrived.ok) throw new Error(arrived.error.code);
    const stock = inv([...entries, ...arrived.value]).spirits[product.id]!;
    expect(stock.remainingCostFen).toBe(6_020_000 + 6 * 215_000);
  });

  it('撤销到货会同时反向在途与目标仓两条腿', () => {
    const entries = withTransit(200_000);
    const arrived = arriveFromTransit(inv(entries), product, { to: 'store', cases: 0, bottles: 6 }, ctx);
    if (!arrived.ok) throw new Error(arrived.error.code);
    const all = [...entries, ...arrived.value];
    const reversed = reverseEntry(
      inv(all),
      all,
      arrived.value[0]!.id,
      resolveReverseMode(ctx.now, ctx.now),
      ctx
    );
    if (!reversed.ok) throw new Error(reversed.error.code);
    const stock = inv([...all, ...reversed.value]).spirits[product.id]!;
    expect(stock.inTransit).toBe(6);
    expect(stock.inTransitCostFen).toBe(1_200_000);
    expect(stock.totalBottles).toBe(28);
  });
});
