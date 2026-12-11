import type { Customer, GiftCard, LedgerEntry, Product, SalesOrder, SellableWarehouse } from '../domain/models';
import { SELLABLE_WAREHOUSES } from '../domain/models';

export const demoProducts: Product[] = [
  {
    id: 'sp1',
    nameZh: '飞天茅台 53°',
    nameEn: 'Feitian Moutai 53°',
    category: 'baijiu',
    bottlesPerCase: 6,
    referencePriceFen: 248_000,
    safetyStockBottles: 12,
    brandZh: '茅台',
    brandEn: 'Moutai',
    spec: '53%vol 500ml'
  },
  {
    id: 'sp2',
    nameZh: '五粮液 普五 52°',
    nameEn: 'Wuliangye 52°',
    category: 'baijiu',
    bottlesPerCase: 6,
    referencePriceFen: 98_000,
    safetyStockBottles: 12,
    brandZh: '五粮液',
    brandEn: 'Wuliangye',
    spec: '52%vol 500ml'
  },
  {
    id: 'sp3',
    nameZh: '国窖 1573 52°',
    nameEn: 'Guojiao 1573 52°',
    category: 'baijiu',
    bottlesPerCase: 6,
    referencePriceFen: 82_000,
    safetyStockBottles: 12,
    brandZh: '泸州老窖',
    brandEn: 'Luzhou Laojiao',
    spec: '52%vol 500ml'
  },
  {
    id: 'sp4',
    nameZh: '水晶剑南春 52°',
    nameEn: 'Crystal Jiannanchun 52°',
    category: 'baijiu',
    bottlesPerCase: 6,
    referencePriceFen: 43_000,
    safetyStockBottles: 12,
    brandZh: '剑南春',
    brandEn: 'Jiannanchun',
    spec: '52%vol 500ml'
  },
  {
    id: 'sp5',
    nameZh: '洋河 梦之蓝 M6+',
    nameEn: 'Yanghe Dream M6+',
    category: 'baijiu',
    bottlesPerCase: 6,
    referencePriceFen: 62_000,
    safetyStockBottles: 12,
    brandZh: '洋河',
    brandEn: 'Yanghe',
    spec: '52%vol 550ml'
  },
  {
    id: 'sp6',
    nameZh: '奔富 Bin 407',
    nameEn: 'Penfolds Bin 407',
    category: 'wine',
    bottlesPerCase: 6,
    referencePriceFen: 52_000,
    safetyStockBottles: 6,
    brandZh: '奔富',
    brandEn: 'Penfolds',
    spec: '14.5%vol 750ml'
  },
  {
    id: 'sp7',
    nameZh: '拉菲 传奇波尔多',
    nameEn: 'Lafite Legende Bordeaux',
    category: 'wine',
    bottlesPerCase: 6,
    referencePriceFen: 22_000,
    safetyStockBottles: 6,
    brandZh: '拉菲',
    brandEn: 'Lafite',
    spec: '13%vol 750ml'
  },
  {
    id: 'sp8',
    nameZh: '麦卡伦 12 年',
    nameEn: 'Macallan 12 Years',
    category: 'whisky',
    bottlesPerCase: 6,
    referencePriceFen: 68_000,
    safetyStockBottles: 6,
    brandZh: '麦卡伦',
    brandEn: 'Macallan',
    spec: '40%vol 700ml'
  },
  {
    id: 'sp9',
    nameZh: '青岛啤酒 经典',
    nameEn: 'Tsingtao Classic',
    category: 'beer',
    bottlesPerCase: 24,
    referencePriceFen: 780,
    safetyStockBottles: 48,
    brandZh: '青岛',
    brandEn: 'Tsingtao',
    spec: '4.8%vol 500ml'
  },
  {
    id: 'sp10',
    nameZh: '轩尼诗 VSOP',
    nameEn: 'Hennessy VSOP',
    category: 'whisky',
    bottlesPerCase: 6,
    referencePriceFen: 42_000,
    safetyStockBottles: 6,
    brandZh: '轩尼诗',
    brandEn: 'Hennessy',
    spec: '40%vol 700ml'
  }
];

export function productById(products: readonly Product[], id: string): Product | undefined {
  return products.find(product => product.id === id);
}

// ===== 新需求 mock：客户 / 销售单 / 提货卡 =====

const DAY = 86_400_000;

export function demoCustomers(now: number): Customer[] {
  return [
    {
      id: 'cu1',
      nameZh: '华宴餐饮集团',
      nameEn: 'Huayan Restaurant Group',
      phone: '13800000001',
      note: '签约客户，月均 12 万',
      createdAt: now - 180 * DAY
    },
    {
      id: 'cu2',
      nameZh: '金鼎私人会所',
      nameEn: 'Jinding Private Club',
      phone: '13800000002',
      note: 'VIP 客户，茅台大客户',
      createdAt: now - 120 * DAY
    },
    {
      id: 'cu3',
      nameZh: '李经理',
      nameEn: 'Manager Li',
      phone: '13900000003',
      note: '企业团购',
      createdAt: now - 60 * DAY
    },
    {
      id: 'cu4',
      nameZh: '散客张先生',
      nameEn: 'Mr Zhang',
      phone: '',
      createdAt: now - 15 * DAY
    }
  ];
}

/**
 * 从 demo-ledger.ts 生成的 entries 中找到所有 kind='out' 且无 salesOrderId 的条目，
 * 为它们各创建一个 SalesOrder 并回写 salesOrderId（side-effect patch entries）。
 * 再额外 seed 2 张 pending 状态的销售单，演示"两步走"。
 */
export function demoSalesOrders(
  products: readonly Product[],
  customers: readonly Customer[],
  entries: LedgerEntry[],
  now: number
): SalesOrder[] {
  const orders: SalesOrder[] = [];
  let nextOrderSeq = 1;

  const makeOrderId = () => `so-seed-${nextOrderSeq++}`;

  // 1. 把 demo-ledger 里已有的 out 流水各绑一个 SalesOrder
  const outEntries = entries.filter(
    e => e.kind === 'out' && e.salesOrderId === undefined && e.reversesEntryId === undefined
  );
  for (const e of outEntries) {
    const product = productById(products, e.spiritId);
    if (!product) continue;
    // 分配一个客户（轮转 cu1-cu3）
    const cu = customers[(orders.length % customers.length)]!;
    const orderId = makeOrderId();
    const bottles = Math.abs(e.bottlesDelta);
    const cases = Math.floor(bottles / product.bottlesPerCase);
    const leftover = bottles % product.bottlesPerCase;
    const order: SalesOrder = {
      id: orderId,
      customerId: cu.id,
      spiritId: e.spiritId,
      warehouse: e.warehouse as SellableWarehouse,
      averageCostFenAtOrder: e.cogsFen ? Math.round(e.cogsFen / bottles) : product.referencePriceFen,
      cases,
      bottles: leftover === 0 ? 0 : leftover,
      unitPriceFen: e.unitPriceFen ?? product.referencePriceFen,
      revenueFen: e.unitPriceFen ? e.unitPriceFen * bottles : 0,
      cogsFen: e.cogsFen ?? 0,
      grossProfitFen: e.grossProfitFen ?? 0,
      status: 'shipped',
      orderNo: `SO${String(nextOrderSeq - 1).padStart(5, '0')}`,
      createdAt: e.occurredAt - 1000, // 下单时间比发货早一点点
      shippedAt: e.occurredAt
    };
    orders.push(order);
    // side-effect patch
    e.salesOrderId = orderId;
    e.customerId = cu.id;
  }

  // 2. 额外 seed 2 张 pending 销售单（未落库存）
  const pendingProduct1 = productById(products, 'sp1')!;
  const pendingProduct2 = productById(products, 'sp3')!;
  const pendingWarehouse = SELLABLE_WAREHOUSES[0];

  const soPending1Id = makeOrderId();
  orders.push({
    id: soPending1Id,
    customerId: customers[1]!.id,
    spiritId: 'sp1',
    warehouse: pendingWarehouse,
    averageCostFenAtOrder: pendingProduct1.referencePriceFen,
    cases: 2,
    bottles: 0,
    unitPriceFen: 258_000,
    revenueFen: 0,
    cogsFen: 0,
    grossProfitFen: 0,
    status: 'pending',
    orderNo: `SO${String(nextOrderSeq - 1).padStart(5, '0')}`,
    createdAt: now - 1 * DAY,
    note: '金鼎会所预定 2 件飞天，待发货'
  });

  const soPending2Id = makeOrderId();
  orders.push({
    id: soPending2Id,
    customerId: customers[2]!.id,
    spiritId: 'sp3',
    warehouse: pendingWarehouse,
    averageCostFenAtOrder: pendingProduct2.referencePriceFen,
    cases: 1,
    bottles: 0,
    unitPriceFen: 86_000,
    revenueFen: 0,
    cogsFen: 0,
    grossProfitFen: 0,
    status: 'pending',
    orderNo: `SO${String(nextOrderSeq - 1).padStart(5, '0')}`,
    createdAt: now - 4 * 3600_000,
    note: '李经理团购'
  });

  return orders;
}

export function demoGiftCards(
  products: readonly Product[],
  entries: readonly LedgerEntry[],
  now: number
): GiftCard[] {
  const sp2 = productById(products, 'sp2');
  if (!sp2) return [];
  return [
    {
      id: 'g1',
      customerId: 'cu1',
      spiritId: 'sp2',
      warehouse: 'store',
      bottles: 6,
      issuePriceFen: 95_000,
      issueCostFen: 92_000,
      status: 'active',
      note: '华宴年会提货券',
      createdAt: now - 30 * DAY,
      expiredAt: now + 180 * DAY
    },
    {
      id: 'g2',
      customerId: 'cu2',
      spiritId: 'sp1',
      warehouse: 'store',
      bottles: 2,
      issuePriceFen: 230_000,
      issueCostFen: 215_000,
      status: 'active',
      note: '金鼎会所中秋礼',
      createdAt: now - 15 * DAY,
      expiredAt: now + 90 * DAY
    },
    {
      id: 'g3',
      spiritId: 'sp7',
      warehouse: 'warehouse',
      bottles: 3,
      issuePriceFen: 20_000,
      issueCostFen: 19_800,
      status: 'redeemed',
      createdAt: now - 200 * DAY,
      expiredAt: now - 20 * DAY,
      redeemedOrderId: 'so-seed-1',
      redeemedAt: now - 180 * DAY
    }
  ];
}
