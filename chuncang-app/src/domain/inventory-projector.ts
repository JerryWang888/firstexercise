import { roundHalfUp } from './money';
import type { Inventory, LedgerEntry, SellableWarehouse, SpiritStock, WarehouseId } from './models';
import { SELLABLE_WAREHOUSES } from './models';

function emptyStock(spiritId: string): SpiritStock {
  return {
    spiritId,
    totalBottles: 0,
    byWarehouse: { store: 0, warehouse: 0, consignment: 0 },
    inTransit: 0,
    inTransitCostFen: 0,
    remainingCostFen: 0,
    averageCostFen: 0
  };
}

export function getStock(inventory: Inventory, spiritId: string): SpiritStock {
  return inventory.spirits[spiritId] ?? emptyStock(spiritId);
}

export function isSellableWarehouse(id: WarehouseId): id is SellableWarehouse {
  return (SELLABLE_WAREHOUSES as readonly string[]).includes(id);
}

/**
 * 由追加流水重放得到库存投影。
 * 金额与数量增量的计算在命令创建时完成，因此重放与顺序无关。
 */
export function projectInventory(entries: readonly LedgerEntry[]): Inventory {
  const ordered = [...entries].sort((a, b) => {
    const byTime = a.occurredAt - b.occurredAt;
    if (byTime !== 0) return byTime;
    const bySeq = (a.seq ?? 0) - (b.seq ?? 0);
    if (bySeq !== 0) return bySeq;
    return a.id.localeCompare(b.id);
  });

  const spirits: Record<string, SpiritStock> = {};
  // 已被撤销/红冲的原流水不再算作“最近一次入库/出库”，避免撤销后周转与滞销仍按原时间判断
  const reversed = new Set<string>();
  for (const entry of ordered) {
    if (entry.reversesEntryId) reversed.add(entry.reversesEntryId);
  }

  for (const entry of ordered) {
    const stock = (spirits[entry.spiritId] ??= emptyStock(entry.spiritId));

    if (entry.warehouse === 'transit') {
      // 在途只累计数量与在途成本，不进入可售库存与可售均价
      stock.inTransit += entry.bottlesDelta;
      stock.inTransitCostFen += entry.costDeltaFen;
    } else {
      stock.byWarehouse[entry.warehouse] += entry.bottlesDelta;
      stock.totalBottles += entry.bottlesDelta;
      stock.remainingCostFen += entry.costDeltaFen;
    }

    if (reversed.has(entry.id)) continue;
    if (
      entry.bottlesDelta > 0 &&
      entry.warehouse !== 'transit' &&
      entry.kind !== 'transfer-in' &&
      entry.kind !== 'undo' &&
      entry.kind !== 'reversal'
    ) {
      stock.lastInboundAt = entry.occurredAt;
    }
    if (entry.bottlesDelta < 0 && entry.kind === 'out') {
      stock.lastOutboundAt = entry.occurredAt;
    }
  }

  let totalBottles = 0;
  let totalCostFen = 0;
  for (const stock of Object.values(spirits)) {
    totalBottles += stock.totalBottles;
    totalCostFen += stock.remainingCostFen;
    stock.averageCostFen = stock.totalBottles > 0 ? roundHalfUp(stock.remainingCostFen / stock.totalBottles) : 0;
  }

  return { spirits, totalBottles, totalCostFen };
}
