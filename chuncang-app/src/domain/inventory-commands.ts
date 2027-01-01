import { roundHalfUp } from './money';
import { bottlesFrom } from './quantity';
import { getStock, isSellableWarehouse } from './inventory-projector';
import type {
  Inventory,
  LedgerEntry,
  Product,
  Result,
  ReverseMode,
  SellableWarehouse,
  WarehouseId
} from './models';
import { fail, ok } from './models';

export interface CommandContext {
  now: number;
  nextId: () => string;
}

export interface RecordInput {
  warehouse: SellableWarehouse;
  cases: number;
  bottles: number;
  note?: string;
}

export interface ReceiveInput extends Omit<RecordInput, 'warehouse'> {
  warehouse: WarehouseId;
  unitCostFen: number;
}

export interface IssueInput extends RecordInput {
  unitPriceFen: number;
}

export interface TransferInput {
  from: SellableWarehouse;
  to: SellableWarehouse;
  cases: number;
  bottles: number;
  note?: string;
}

export type AdjustInput =
  | { warehouse: SellableWarehouse; kind: 'stocktake'; physicalBottles: number; note?: string }
  | { warehouse: SellableWarehouse; kind: 'loss'; bottles: number; note?: string };

const UNDO_WINDOW_MS = 60_000;

export function resolveReverseMode(occurredAt: number, now: number): ReverseMode {
  return now - occurredAt <= UNDO_WINDOW_MS ? 'undo' : 'reversal';
}

function quantityOf(input: { cases: number; bottles: number }, product: Product): Result<number> {
  const bottles = bottlesFrom(input, product.bottlesPerCase);
  if (bottles === null) return fail('INVALID_QUANTITY', '数量必须是非负整数');
  if (bottles === 0) return fail('INVALID_QUANTITY', '数量必须大于 0');
  return ok(bottles);
}

function costOfInventory(inventory: Inventory, spiritId: string): number {
  return getStock(inventory, spiritId).remainingCostFen;
}

/** 出库/盘亏时按剩余成本比例结转；清空库存时直接结转剩余全部成本，避免尾差。 */
function proportionalCost(inventory: Inventory, spiritId: string, bottles: number): number {
  const stock = getStock(inventory, spiritId);
  if (bottles >= stock.totalBottles) return stock.remainingCostFen;
  if (stock.totalBottles <= 0) return 0;
  return roundHalfUp((stock.remainingCostFen * bottles) / stock.totalBottles);
}

export function receiveStock(
  inventory: Inventory,
  product: Product,
  input: ReceiveInput,
  ctx: CommandContext
): Result<LedgerEntry[]> {
  const quantity = quantityOf(input, product);
  if (!quantity.ok) return fail(quantity.error.code, quantity.error.message);
  if (!Number.isInteger(input.unitCostFen) || input.unitCostFen < 0) {
    return fail('INVALID_PRICE', '入库单价必须是非负整数分');
  }
  if (!isSellableWarehouse(input.warehouse) && input.warehouse !== 'transit') {
    return fail('INVALID_WAREHOUSE', '未知仓位');
  }

  const bottles = quantity.value;
  const entry: LedgerEntry = {
    id: ctx.nextId(),
    spiritId: product.id,
    warehouse: input.warehouse as WarehouseId,
    kind: 'in',
    bottlesDelta: bottles,
    costDeltaFen: bottles * input.unitCostFen,
    unitPriceFen: input.unitCostFen,
    occurredAt: ctx.now,
    ...(input.note ? { note: input.note } : {})
  };
  return ok([entry]);
}

export function issueStock(
  inventory: Inventory,
  product: Product,
  input: IssueInput,
  ctx: CommandContext
): Result<LedgerEntry[]> {
  const quantity = quantityOf(input, product);
  if (!quantity.ok) return fail(quantity.error.code, quantity.error.message);
  if (!Number.isInteger(input.unitPriceFen) || input.unitPriceFen < 0) {
    return fail('INVALID_PRICE', '成交价必须是非负整数分');
  }
  if (!isSellableWarehouse(input.warehouse)) {
    return fail('WAREHOUSE_NOT_SELLABLE', '在途库存不可直接出库');
  }

  const stock = getStock(inventory, product.id);
  const bottles = quantity.value;
  if (stock.byWarehouse[input.warehouse] < bottles) {
    return fail('INSUFFICIENT_STOCK', '该仓位库存不足');
  }

  const cogsFen = proportionalCost(inventory, product.id, bottles);
  const revenueFen = bottles * input.unitPriceFen;

  const entry: LedgerEntry = {
    id: ctx.nextId(),
    spiritId: product.id,
    warehouse: input.warehouse,
    kind: 'out',
    bottlesDelta: -bottles,
    costDeltaFen: -cogsFen,
    unitPriceFen: input.unitPriceFen,
    cogsFen,
    grossProfitFen: revenueFen - cogsFen,
    occurredAt: ctx.now,
    ...(input.note ? { note: input.note } : {})
  };
  return ok([entry]);
}

export function transferStock(
  inventory: Inventory,
  product: Product,
  input: TransferInput,
  ctx: CommandContext
): Result<LedgerEntry[]> {
  if (input.from === input.to) return fail('INVALID_WAREHOUSE', '调出与调入库位不能相同');
  if (!isSellableWarehouse(input.from) || !isSellableWarehouse(input.to)) {
    return fail('INVALID_WAREHOUSE', '在途仓不参与调拨');
  }

  const quantity = quantityOf(input, product);
  if (!quantity.ok) return fail(quantity.error.code, quantity.error.message);

  const bottles = quantity.value;
  const stock = getStock(inventory, product.id);
  if (stock.byWarehouse[input.from] < bottles) {
    return fail('INSUFFICIENT_STOCK', '调出仓位库存不足');
  }

  const transferId = ctx.nextId();
  const base = {
    spiritId: product.id,
    occurredAt: ctx.now,
    transferId,
    ...(input.note ? { note: input.note } : {})
  };

  return ok([
    {
      ...base,
      id: ctx.nextId(),
      warehouse: input.from,
      kind: 'transfer-out',
      bottlesDelta: -bottles,
      costDeltaFen: 0
    },
    {
      ...base,
      id: ctx.nextId(),
      warehouse: input.to,
      kind: 'transfer-in',
      bottlesDelta: bottles,
      costDeltaFen: 0
    }
  ]);
}

export interface TransitArriveInput {
  to: SellableWarehouse;
  cases: number;
  bottles: number;
  note?: string;
}

/**
 * 在途到货：从「在途」仓转入门店/仓库。
 * 一次到货生成两条流水（在途转出 + 目标仓转入），成本按在途均价结转，
 * 在途没有成本时退回可售均价、再退回参考价，避免成本凭空出现或丢失。
 */
export function arriveFromTransit(
  inventory: Inventory,
  product: Product,
  input: TransitArriveInput,
  ctx: CommandContext
): Result<LedgerEntry[]> {
  if (!isSellableWarehouse(input.to)) return fail('INVALID_WAREHOUSE', '到货仓位不合法');

  const quantity = quantityOf(input, product);
  if (!quantity.ok) return fail(quantity.error.code, quantity.error.message);

  const bottles = quantity.value;
  const stock = getStock(inventory, product.id);
  if (stock.inTransit < bottles) return fail('INSUFFICIENT_STOCK', '在途库存不足');

  const transitUnitCost = stock.inTransit > 0 ? roundHalfUp(stock.inTransitCostFen / stock.inTransit) : 0;
  const unitCostFen = transitUnitCost > 0 ? transitUnitCost : stock.averageCostFen || product.referencePriceFen;
  // 全部到货时直接结转剩余在途成本，避免除法尾差留在在途仓
  const costFen = bottles >= stock.inTransit && transitUnitCost > 0 ? stock.inTransitCostFen : unitCostFen * bottles;

  const transferId = ctx.nextId();
  const base = {
    spiritId: product.id,
    occurredAt: ctx.now,
    transferId,
    ...(input.note ? { note: input.note } : {})
  };

  return ok([
    {
      ...base,
      id: ctx.nextId(),
      warehouse: 'transit',
      kind: 'transfer-out',
      bottlesDelta: -bottles,
      costDeltaFen: -costFen
    },
    {
      ...base,
      id: ctx.nextId(),
      warehouse: input.to,
      kind: 'transfer-in',
      bottlesDelta: bottles,
      costDeltaFen: costFen
    }
  ]);
}

export function adjustStock(
  inventory: Inventory,
  product: Product,
  input: AdjustInput,
  ctx: CommandContext
): Result<LedgerEntry[]> {
  if (!isSellableWarehouse(input.warehouse)) {
    return fail('INVALID_WAREHOUSE', '未知仓位');
  }

  const stock = getStock(inventory, product.id);
  const current = stock.byWarehouse[input.warehouse];

  if (input.kind === 'stocktake') {
    if (!Number.isInteger(input.physicalBottles) || input.physicalBottles < 0) {
      return fail('INVALID_QUANTITY', '实盘数量必须是非负整数');
    }
    const delta = input.physicalBottles - current;
    if (delta === 0) return fail('NO_DIFFERENCE', '实盘与账面一致，无需调整');

    const costDeltaFen = delta > 0 ? delta * stock.averageCostFen : -proportionalCost(inventory, product.id, -delta);
    return ok([
      {
        id: ctx.nextId(),
        spiritId: product.id,
        warehouse: input.warehouse,
        kind: 'stocktake',
        bottlesDelta: delta,
        costDeltaFen,
        occurredAt: ctx.now,
        ...(input.note ? { note: input.note } : {})
      }
    ]);
  }

  if (!Number.isInteger(input.bottles) || input.bottles < 0) {
    return fail('INVALID_QUANTITY', '数量必须是非负整数');
  }

  const bottles = input.bottles;
  if (bottles === 0) return fail('INVALID_QUANTITY', '损耗数量必须大于 0');
  if (bottles > current) return fail('INSUFFICIENT_STOCK', '损耗数量超过该仓位库存');

  return ok([
    {
      id: ctx.nextId(),
      spiritId: product.id,
      warehouse: input.warehouse,
      kind: 'loss',
      bottlesDelta: -bottles,
      costDeltaFen: -proportionalCost(inventory, product.id, bottles),
      occurredAt: ctx.now,
      ...(input.note ? { note: input.note } : {})
    }
  ]);
}

/**
 * 撤销/红冲统一实现：生成反向流水，永不做快照恢复。
 * 调拨任一条腿触发时，同组两腿一起反向。
 */
export function reverseEntry(
  inventory: Inventory,
  entries: readonly LedgerEntry[],
  entryId: string,
  mode: ReverseMode,
  ctx: CommandContext
): Result<LedgerEntry[]> {
  const original = entries.find(entry => entry.id === entryId);
  if (!original) return fail('ENTRY_NOT_FOUND', '找不到要撤销的流水');
  if (original.kind === 'undo' || original.kind === 'reversal') {
    return fail('CANNOT_REVERSE', '反向流水不可再次撤销');
  }
  if (entries.some(entry => entry.reversesEntryId === original.id)) {
    return fail('ALREADY_REVERSED', '该流水已经撤销或红冲');
  }

  const targets = original.transferId
    ? entries.filter(entry => entry.transferId === original.transferId)
    : [original];

  const reverses: LedgerEntry[] = targets.map(target => ({
    id: ctx.nextId(),
    spiritId: target.spiritId,
    warehouse: target.warehouse,
    kind: mode,
    bottlesDelta: -target.bottlesDelta,
    costDeltaFen: -target.costDeltaFen,
    occurredAt: ctx.now,
    reversesEntryId: target.id
  }));

  const after = projectAfter(inventory, reverses);
  if (!after.ok) return fail(after.error.code, after.error.message);

  return ok(reverses);
}

function projectAfter(inventory: Inventory, entries: readonly LedgerEntry[]): Result<true> {
  for (const entry of entries) {
    const stock = inventory.spirits[entry.spiritId];
    if (!stock) return fail('ENTRY_NOT_FOUND', '库存中不存在该酒品');
    if (entry.warehouse === 'transit') {
      if (stock.inTransit + entry.bottlesDelta < 0) {
        return fail('INSUFFICIENT_STOCK', '在途库存不足，无法撤销');
      }
      if (stock.inTransitCostFen + entry.costDeltaFen < 0) {
        return fail('INSUFFICIENT_STOCK', '在途成本已发生变动，无法直接撤销');
      }
    } else {
      if (stock.byWarehouse[entry.warehouse] + entry.bottlesDelta < 0) {
        return fail('INSUFFICIENT_STOCK', '库存已发生变动，无法直接撤销该入库');
      }
      if (stock.remainingCostFen + entry.costDeltaFen < 0) {
        return fail('INSUFFICIENT_STOCK', '库存成本已发生变动，无法直接撤销');
      }
    }
  }
  return ok(true);
}

// ===== 两步走销售 / 提货卡 =====

export interface ShipSalesOrderInput {
  orderId: string;
  customerId?: string;
  warehouse: SellableWarehouse;
  cases: number;
  bottles: number;
  unitPriceFen: number;
  note?: string;
}

/**
 * 销售单发货：扣库存 + 记毛利。返回带 salesOrderId / customerId 的 LedgerEntry。
 * 反结账时通过 salesOrderId 找到所有关联流水并批量反向。
 */
export function shipSalesOrder(
  inventory: Inventory,
  product: Product,
  input: ShipSalesOrderInput,
  ctx: CommandContext
): Result<LedgerEntry[]> {
  const qty = bottlesFrom({ cases: input.cases, bottles: input.bottles }, product.bottlesPerCase);
  if (qty === null) return fail('INVALID_QUANTITY', '数量必须是非负整数');
  if (qty === 0) return fail('INVALID_QUANTITY', '数量必须大于 0');
  if (!isSellableWarehouse(input.warehouse)) return fail('WAREHOUSE_NOT_SELLABLE', '在途库存不可直接出库');

  const stock = getStock(inventory, product.id);
  if (stock.byWarehouse[input.warehouse] < qty) return fail('INSUFFICIENT_STOCK', '该仓位库存不足');

  const cogsFen = proportionalCost(inventory, product.id, qty);
  const revenueFen = qty * input.unitPriceFen;

  const entry: LedgerEntry = {
    id: ctx.nextId(),
    spiritId: product.id,
    warehouse: input.warehouse,
    kind: 'out',
    bottlesDelta: -qty,
    costDeltaFen: -cogsFen,
    unitPriceFen: input.unitPriceFen,
    cogsFen,
    grossProfitFen: revenueFen - cogsFen,
    salesOrderId: input.orderId,
    customerId: input.customerId,
    occurredAt: ctx.now,
    ...(input.note ? { note: input.note } : {})
  };
  return ok([entry]);
}

export interface IssueGiftCardInput {
  spiritId: string;
  warehouse: SellableWarehouse;
  bottles: number;
  issuePriceFen: number;
  customerId?: string;
  note?: string;
}

/** 提货卡发放：从主仓扣货，kind='gift-out'。 */
export function issueGiftCard(
  inventory: Inventory,
  product: Product,
  input: IssueGiftCardInput,
  ctx: CommandContext
): Result<LedgerEntry[]> {
  if (!Number.isInteger(input.bottles) || input.bottles <= 0)
    return fail('INVALID_QUANTITY', '瓶数必须是正整数');
  if (!isSellableWarehouse(input.warehouse)) return fail('WAREHOUSE_NOT_SELLABLE', '未知仓位');

  const stock = getStock(inventory, product.id);
  if (stock.byWarehouse[input.warehouse] < input.bottles)
    return fail('INSUFFICIENT_STOCK', '该仓位库存不足');

  const costDeltaFen = -proportionalCost(inventory, product.id, input.bottles);
  const revenueFen = input.bottles * input.issuePriceFen;

  const entry: LedgerEntry = {
    id: ctx.nextId(),
    spiritId: product.id,
    warehouse: input.warehouse,
    kind: 'gift-out',
    bottlesDelta: -input.bottles,
    costDeltaFen,
    unitPriceFen: input.issuePriceFen,
    cogsFen: -costDeltaFen,
    grossProfitFen: revenueFen - (-costDeltaFen),
    customerId: input.customerId,
    occurredAt: ctx.now,
    ...(input.note ? { note: input.note } : {})
  };
  return ok([entry]);
}

export interface RedeemGiftCardInput {
  giftCardId: string;
  orderId: string;
  spiritId: string;
  warehouse: SellableWarehouse;
  bottles: number;
  unitPriceFen: number;
  customerId?: string;
  note?: string;
}

/** 提货卡兑换：kind='gift-redeem'，绑定销售单，内部走 out 逻辑。 */
export function redeemGiftCard(
  inventory: Inventory,
  product: Product,
  input: RedeemGiftCardInput,
  ctx: CommandContext
): Result<LedgerEntry[]> {
  if (!Number.isInteger(input.bottles) || input.bottles <= 0)
    return fail('INVALID_QUANTITY', '瓶数必须是正整数');
  if (!isSellableWarehouse(input.warehouse)) return fail('WAREHOUSE_NOT_SELLABLE', '未知仓位');

  const stock = getStock(inventory, product.id);
  if (stock.byWarehouse[input.warehouse] < input.bottles)
    return fail('INSUFFICIENT_STOCK', '该仓位库存不足');

  const cogsFen = proportionalCost(inventory, product.id, input.bottles);
  const revenueFen = input.bottles * input.unitPriceFen;

  const entry: LedgerEntry = {
    id: ctx.nextId(),
    spiritId: product.id,
    warehouse: input.warehouse,
    kind: 'gift-redeem',
    bottlesDelta: -input.bottles,
    costDeltaFen: -cogsFen,
    unitPriceFen: input.unitPriceFen,
    cogsFen,
    grossProfitFen: revenueFen - cogsFen,
    salesOrderId: input.orderId,
    customerId: input.customerId,
    giftCardId: input.giftCardId,
    occurredAt: ctx.now,
    ...(input.note ? { note: input.note } : {})
  };
  return ok([entry]);
}
