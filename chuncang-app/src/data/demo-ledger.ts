import type { Inventory, LedgerEntry, Product, SellableWarehouse } from '../domain/models';
import { projectInventory } from '../domain/inventory-projector';

export interface SeedEntry {
  spiritId: string;
  warehouse: SellableWarehouse;
  bottles: number;
  unitCostFen: number;
  daysAgo: number;
}

const DAY = 86_400_000;

export const demoInbound: SeedEntry[] = [
  // ===== 原有 10 款（成本价保留初始进货价，参考售价已在 demoProducts 中更新为真实价）=====
  { spiritId: 'sp1', warehouse: 'store', bottles: 18, unitCostFen: 215_000, daysAgo: 96 },
  { spiritId: 'sp1', warehouse: 'warehouse', bottles: 24, unitCostFen: 218_000, daysAgo: 61 },
  { spiritId: 'sp2', warehouse: 'store', bottles: 18, unitCostFen: 92_000, daysAgo: 88 },
  { spiritId: 'sp3', warehouse: 'warehouse', bottles: 12, unitCostFen: 78_000, daysAgo: 75 },
  { spiritId: 'sp4', warehouse: 'store', bottles: 6, unitCostFen: 42_000, daysAgo: 64 },
  { spiritId: 'sp5', warehouse: 'store', bottles: 24, unitCostFen: 58_000, daysAgo: 47 },
  { spiritId: 'sp6', warehouse: 'warehouse', bottles: 12, unitCostFen: 48_000, daysAgo: 39 },
  { spiritId: 'sp7', warehouse: 'store', bottles: 24, unitCostFen: 19_800, daysAgo: 33 },
  { spiritId: 'sp8', warehouse: 'warehouse', bottles: 6, unitCostFen: 64_000, daysAgo: 28 },
  { spiritId: 'sp9', warehouse: 'warehouse', bottles: 96, unitCostFen: 720, daysAgo: 18 },
  { spiritId: 'sp10', warehouse: 'consignment', bottles: 12, unitCostFen: 38_000, daysAgo: 12 },
  // ===== 新增 11 款 =====
  { spiritId: 'sp11', warehouse: 'warehouse', bottles: 12, unitCostFen: 300_000, daysAgo: 45 },
  { spiritId: 'sp11', warehouse: 'store', bottles: 6, unitCostFen: 310_000, daysAgo: 20 },
  { spiritId: 'sp12', warehouse: 'store', bottles: 24, unitCostFen: 26_000, daysAgo: 55 },
  { spiritId: 'sp12', warehouse: 'warehouse', bottles: 24, unitCostFen: 27_000, daysAgo: 22 },
  { spiritId: 'sp13', warehouse: 'warehouse', bottles: 6, unitCostFen: 240_000, daysAgo: 300 },
  { spiritId: 'sp14', warehouse: 'warehouse', bottles: 12, unitCostFen: 120_000, daysAgo: 60 },
  { spiritId: 'sp15', warehouse: 'warehouse', bottles: 6, unitCostFen: 450_000, daysAgo: 40 },
  { spiritId: 'sp16', warehouse: 'warehouse', bottles: 24, unitCostFen: 58_000, daysAgo: 35 },
  { spiritId: 'sp17', warehouse: 'warehouse', bottles: 24, unitCostFen: 40_000, daysAgo: 28 },
  { spiritId: 'sp18', warehouse: 'warehouse', bottles: 12, unitCostFen: 140_000, daysAgo: 25 },
  { spiritId: 'sp19', warehouse: 'warehouse', bottles: 12, unitCostFen: 100_000, daysAgo: 20 },
  { spiritId: 'sp20', warehouse: 'store', bottles: 12, unitCostFen: 48_000, daysAgo: 18 }
];

/** 部分酒品近期有动销，用于滞销与周转判断。 */
export const demoOutbound: SeedEntry[] = [
  { spiritId: 'sp1', warehouse: 'store', bottles: 6, unitCostFen: 250_000, daysAgo: 9 },
  { spiritId: 'sp2', warehouse: 'store', bottles: 6, unitCostFen: 101_000, daysAgo: 6 },
  { spiritId: 'sp4', warehouse: 'store', bottles: 6, unitCostFen: 45_000, daysAgo: 5 },
  { spiritId: 'sp5', warehouse: 'store', bottles: 6, unitCostFen: 66_000, daysAgo: 4 },
  { spiritId: 'sp9', warehouse: 'warehouse', bottles: 24, unitCostFen: 820, daysAgo: 2 },
  // ===== 新增商品动销 =====
  { spiritId: 'sp11', warehouse: 'store', bottles: 2, unitCostFen: 340_000, daysAgo: 8 },
  { spiritId: 'sp14', warehouse: 'store', bottles: 2, unitCostFen: 150_000, daysAgo: 5 },
  { spiritId: 'sp16', warehouse: 'store', bottles: 6, unitCostFen: 70_000, daysAgo: 3 },
  { spiritId: 'sp18', warehouse: 'consignment', bottles: 3, unitCostFen: 170_000, daysAgo: 2 }
];

export function buildSeedLedger(products: readonly Product[], now: number): LedgerEntry[] {
  const entries: LedgerEntry[] = [];
  let seq = 0;
  const push = (entry: Omit<LedgerEntry, 'id' | 'seq' | 'occurredAt'> & { daysAgo: number }) => {
    const { daysAgo, ...rest } = entry;
    seq += 1;
    entries.push({
      ...rest,
      id: `seed-${seq}`,
      seq,
      occurredAt: now - daysAgo * DAY
    });
  };

  for (const item of demoInbound) {
    push({
      spiritId: item.spiritId,
      warehouse: item.warehouse,
      kind: 'in',
      bottlesDelta: item.bottles,
      costDeltaFen: item.bottles * item.unitCostFen,
      unitPriceFen: item.unitCostFen,
      daysAgo: item.daysAgo
    });
  }

  const inbound = projectInventory(entries);
  for (const item of demoOutbound) {
    const stock = inbound.spirits[item.spiritId];
    if (!stock) continue;
    const cogs = Math.floor((stock.remainingCostFen * item.bottles) / stock.totalBottles);
    push({
      spiritId: item.spiritId,
      warehouse: item.warehouse,
      kind: 'out',
      bottlesDelta: -item.bottles,
      costDeltaFen: -cogs,
      unitPriceFen: item.unitCostFen,
      cogsFen: cogs,
      grossProfitFen: item.bottles * item.unitCostFen - cogs,
      daysAgo: item.daysAgo
    });
  }

  return entries;
}

export function inventoryOf(entries: readonly LedgerEntry[]): Inventory {
  return projectInventory(entries);
}
