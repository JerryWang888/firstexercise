import type { Customer, GiftCard, LedgerEntry, Product, SalesOrder, SellableWarehouse } from '../domain/models';
import { SELLABLE_WAREHOUSES } from '../domain/models';

/**
 * 所有参考价为 2026 年 12 月真实渠道零售价/批发价：
 *   茅台系列 —— i茅台 / 贵州茅台公告 2026-07 调价后
 *   五粮液/国窖/洋河 —— 京东自营
 *   拉菲/拉图 —— 北京老酒回收网 2026-12 实时报价
 *   奔富 —— 澳洲 Penfolds 官网 / 国内进口商批发价
 *   轩尼诗/人头马/麦卡伦 —— 一亩田/厦门发改委鉴定基准价 2026-01
 */
export const demoProducts: Product[] = [
  // ===== 白酒 · 茅台 6 款 =====
  {
    id: 'sp1',
    nameZh: '飞天茅台 53° 500ml',
    nameEn: 'Feitian Moutai 53° 500ml',
    category: 'baijiu',
    bottlesPerCase: 6,
    referencePriceFen: 163_900,
    safetyStockBottles: 12,
    brandZh: '茅台',
    brandEn: 'Moutai',
    spec: '53%vol 500ml · 2026 年 i茅台零售价'
  },
  {
    id: 'sp11',
    nameZh: '飞天茅台 53° 1000ml',
    nameEn: 'Feitian Moutai 53° 1L',
    category: 'baijiu',
    bottlesPerCase: 6,
    referencePriceFen: 326_900,
    safetyStockBottles: 6,
    brandZh: '茅台',
    brandEn: 'Moutai',
    spec: '53%vol 1000ml · 公斤装'
  },
  {
    id: 'sp12',
    nameZh: '茅台王子酒 53°',
    nameEn: 'Moutai Prince 53°',
    category: 'baijiu',
    bottlesPerCase: 6,
    referencePriceFen: 29_800,
    safetyStockBottles: 12,
    brandZh: '茅台',
    brandEn: 'Moutai',
    spec: '53%vol 500ml · 入门线'
  },
  {
    id: 'sp13',
    nameZh: '茅台生肖龙年 53°',
    nameEn: 'Moutai Year of the Dragon',
    category: 'baijiu',
    bottlesPerCase: 6,
    referencePriceFen: 268_000,
    safetyStockBottles: 4,
    brandZh: '茅台',
    brandEn: 'Moutai',
    spec: '53%vol 500ml · 2024 纪念款'
  },
  // ===== 白酒 · 其他头部 4 款 =====
  {
    id: 'sp2',
    nameZh: '五粮液 普五 52°',
    nameEn: 'Wuliangye 52° Classic',
    category: 'baijiu',
    bottlesPerCase: 6,
    referencePriceFen: 89_900,
    safetyStockBottles: 12,
    brandZh: '五粮液',
    brandEn: 'Wuliangye',
    spec: '52%vol 500ml · 京东自营价'
  },
  {
    id: 'sp3',
    nameZh: '国窖 1573 52°',
    nameEn: 'Guojiao 1573 52°',
    category: 'baijiu',
    bottlesPerCase: 6,
    referencePriceFen: 86_900,
    safetyStockBottles: 12,
    brandZh: '泸州老窖',
    brandEn: 'Luzhou Laojiao',
    spec: '52%vol 500ml · 京东自营价'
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
  // ===== 高端红酒 6 款（含 sp6/sp7 从旧 demo 升级） =====
  {
    id: 'sp6',
    nameZh: '拉菲古堡正牌 2018',
    nameEn: 'Château Lafite Rothschild 2018',
    category: 'wine',
    bottlesPerCase: 6,
    referencePriceFen: 360_000,
    safetyStockBottles: 3,
    brandZh: '拉菲古堡',
    brandEn: 'Château Lafite',
    spec: 'Bordeaux · Pauillac · 750ml · 2026 北京回收价'
  },
  {
    id: 'sp7',
    nameZh: '拉图酒庄正牌 2019',
    nameEn: 'Château Latour 2019',
    category: 'wine',
    bottlesPerCase: 6,
    referencePriceFen: 310_000,
    safetyStockBottles: 3,
    brandZh: '拉图酒庄',
    brandEn: 'Château Latour',
    spec: 'Bordeaux · Pauillac · 750ml · 2026 北京回收价'
  },
  {
    id: 'sp14',
    nameZh: '拉菲古堡副牌 2020',
    nameEn: 'Carruades de Lafite 2020',
    category: 'wine',
    bottlesPerCase: 6,
    referencePriceFen: 140_000,
    safetyStockBottles: 6,
    brandZh: '拉菲古堡',
    brandEn: 'Château Lafite',
    spec: '副牌 · 750ml · 2026 北京回收价'
  },
  {
    id: 'sp15',
    nameZh: '奔富 葛兰许 2019',
    nameEn: 'Penfolds Grange 2019',
    category: 'wine',
    bottlesPerCase: 6,
    referencePriceFen: 480_000,
    safetyStockBottles: 2,
    brandZh: '奔富',
    brandEn: 'Penfolds',
    spec: '澳洲酒王 · Shiraz · 750ml · Penfolds A$850'
  },
  {
    id: 'sp16',
    nameZh: '奔富 Bin 407',
    nameEn: 'Penfolds Bin 407',
    category: 'wine',
    bottlesPerCase: 6,
    referencePriceFen: 65_000,
    safetyStockBottles: 6,
    brandZh: '奔富',
    brandEn: 'Penfolds',
    spec: 'Cabernet Sauvignon · 750ml · 国内批发价'
  },
  {
    id: 'sp17',
    nameZh: '奔富 Bin 389',
    nameEn: 'Penfolds Bin 389',
    category: 'wine',
    bottlesPerCase: 6,
    referencePriceFen: 45_000,
    safetyStockBottles: 6,
    brandZh: '奔富',
    brandEn: 'Penfolds',
    spec: 'Cabernet Shiraz · 750ml · 国内批发价'
  },
  // ===== 高端洋酒 5 款 =====
  {
    id: 'sp8',
    nameZh: '麦卡伦 18 年',
    nameEn: 'Macallan 18 Years',
    category: 'whisky',
    bottlesPerCase: 6,
    referencePriceFen: 120_000,
    safetyStockBottles: 6,
    brandZh: '麦卡伦',
    brandEn: 'Macallan',
    spec: 'Speyside · Sherry Cask · 700ml'
  },
  {
    id: 'sp10',
    nameZh: '轩尼诗 VSOP',
    nameEn: 'Hennessy VSOP',
    category: 'whisky',
    bottlesPerCase: 6,
    referencePriceFen: 45_400,
    safetyStockBottles: 6,
    brandZh: '轩尼诗',
    brandEn: 'Hennessy',
    spec: '干邑白兰地 · 700ml · 京东自营到手价'
  },
  {
    id: 'sp18',
    nameZh: '轩尼诗 XO',
    nameEn: 'Hennessy XO',
    category: 'whisky',
    bottlesPerCase: 6,
    referencePriceFen: 158_000,
    safetyStockBottles: 4,
    brandZh: '轩尼诗',
    brandEn: 'Hennessy',
    spec: '干邑白兰地 · 700ml · 一亩田批发价'
  },
  {
    id: 'sp19',
    nameZh: '人头马 XO',
    nameEn: 'Rémy Martin XO',
    category: 'whisky',
    bottlesPerCase: 6,
    referencePriceFen: 115_000,
    safetyStockBottles: 4,
    brandZh: '人头马',
    brandEn: 'Rémy Martin',
    spec: '干邑白兰地 · 700ml · 一亩田批发价'
  },
  {
    id: 'sp20',
    nameZh: '麦卡伦 12 年',
    nameEn: 'Macallan 12 Years',
    category: 'whisky',
    bottlesPerCase: 6,
    referencePriceFen: 55_000,
    safetyStockBottles: 6,
    brandZh: '麦卡伦',
    brandEn: 'Macallan',
    spec: 'Speyside · Double Cask · 700ml'
  },
  // ===== 啤酒（凑品类，平价） =====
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
      note: 'VIP 客户，茅台/拉菲/拉图大客户',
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
      createdAt: e.occurredAt - 1000,
      shippedAt: e.occurredAt
    };
    orders.push(order);
    e.salesOrderId = orderId;
    e.customerId = cu.id;
  }

  // 2. 额外 seed 2 张 pending 销售单（未落库存）
  const pendingProduct1 = productById(products, 'sp1')!;
  const pendingProduct2 = productById(products, 'sp6')!;

  const soPending1Id = makeOrderId();
  orders.push({
    id: soPending1Id,
    customerId: customers[1]!.id,
    spiritId: 'sp1',
    warehouse: SELLABLE_WAREHOUSES[0],
    averageCostFenAtOrder: pendingProduct1.referencePriceFen,
    cases: 2,
    bottles: 0,
    unitPriceFen: 169_900,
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
    spiritId: 'sp6',
    warehouse: SELLABLE_WAREHOUSES[0],
    averageCostFenAtOrder: pendingProduct2.referencePriceFen,
    cases: 1,
    bottles: 0,
    unitPriceFen: 375_000,
    revenueFen: 0,
    cogsFen: 0,
    grossProfitFen: 0,
    status: 'pending',
    orderNo: `SO${String(nextOrderSeq - 1).padStart(5, '0')}`,
    createdAt: now - 4 * 3600_000,
    note: '李经理企业年会用酒，1 件拉菲正牌'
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
      issuePriceFen: 87_000,
      issueCostFen: 82_000,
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
      issuePriceFen: 160_000,
      issueCostFen: 145_000,
      status: 'active',
      note: '金鼎会所中秋礼',
      createdAt: now - 15 * DAY,
      expiredAt: now + 90 * DAY
    },
    {
      id: 'g3',
      spiritId: 'sp14',
      warehouse: 'warehouse',
      bottles: 1,
      issuePriceFen: 135_000,
      issueCostFen: 125_000,
      status: 'redeemed',
      createdAt: now - 200 * DAY,
      expiredAt: now - 20 * DAY,
      redeemedOrderId: 'so-seed-1',
      redeemedAt: now - 180 * DAY
    }
  ];
}
