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
  { spiritId: 'sp10', warehouse: 'consignment', bottles: 12, unitCostFen: 38_000, daysAgo: 12 }
];

/** 部分酒品近期有动销，用于滞销与周转判断。 */
export const demoOutbound: SeedEntry[] = [
  { spiritId: 'sp1', warehouse: 'store', bottles: 6, unitCostFen: 250_000, daysAgo: 9 },
  { spiritId: 'sp2', warehouse: 'store', bottles: 6, unitCostFen: 101_000, daysAgo: 6 },
  { spiritId: 'sp4', warehouse: 'store', bottles: 6, unitCostFen: 45_000, daysAgo: 5 },
  { spiritId: 'sp5', warehouse: 'store', bottles: 6, unitCostFen: 66_000, daysAgo: 4 },
  { spiritId: 'sp9', warehouse: 'warehouse', bottles: 24, unitCostFen: 820, daysAgo: 2 }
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
