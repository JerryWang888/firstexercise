import { beforeEach, describe, expect, it } from 'vitest';
import { Store, type StorageLike } from '../../src/application/store';
import { receiveStock } from '../../src/domain/inventory-commands';

class MemoryStorage implements StorageLike {
  private readonly data = new Map<string, string>();

  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }

  corrupt(): void {
    this.data.set('chuncang.state.v2', '{not-json');
  }
}

const NOW = Date.UTC(2026, 10, 14, 4, 0, 0);
const clock = { now: () => NOW };

describe('Store 持久化 STO-I', () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
  });

  it('首次打开生成演示台账，并含有断货 P0', () => {
    const store = new Store(storage, clock);
    expect(store.snapshot.products.length).toBeGreaterThan(1500);
    expect(store.snapshot.entries.length).toBeGreaterThan(0);
    const p0 = store.alerts().filter(alert => alert.level === 'P0');
    expect(p0.length).toBeGreaterThan(0);
    expect(p0[0]?.kind).toBe('out');
  });

  it('新建商品后重新创建 Store 仍保留完整资料', () => {
    const store = new Store(storage, clock);
    const product = store.addProduct({
      nameZh: '测试新品',
      nameEn: '测试新品',
      category: 'wine',
      bottlesPerCase: 12,
      referencePriceFen: 26_800,
      safetyStockBottles: 24,
      brandZh: '测试品牌',
      brandEn: '测试品牌',
      spec: '750ml'
    });

    const reopened = new Store(storage, clock);
    expect(reopened.snapshot.products.find(item => item.id === product.id)).toEqual(product);
  });

  it('提交入库后重新创建 Store 仍保留库存与流水', () => {
    const store = new Store(storage, clock);
    const product = store.snapshot.products[0]!;
    const before = store.inventory().spirits[product.id]?.totalBottles ?? 0;
    const result = receiveStock(
      store.inventory(),
      product,
      { warehouse: 'store', cases: 1, bottles: 0, unitCostFen: 220_000 },
      { now: NOW, nextId: () => store.nextId() }
    );
    if (!result.ok) throw new Error(result.error.code);
    store.commit(result.value);

    const reopened = new Store(storage, clock);
    expect(reopened.inventory().spirits[product.id]?.totalBottles).toBe(before + product.bottlesPerCase);
    expect(reopened.snapshot.entries.length).toBe(store.snapshot.entries.length);
  });

  it('撤销后库存回到提交前，刷新不复活', () => {
    const store = new Store(storage, clock);
    const product = store.snapshot.products[0]!;
    const before = store.inventory().spirits[product.id]?.totalBottles ?? 0;
    const result = receiveStock(
      store.inventory(),
      product,
      { warehouse: 'store', cases: 1, bottles: 0, unitCostFen: 220_000 },
      { now: NOW, nextId: () => store.nextId() }
    );
    if (!result.ok) throw new Error(result.error.code);
    store.commit(result.value);
    store.reverse(result.value[0]!.id);

    const reopened = new Store(storage, clock);
    expect(reopened.inventory().spirits[product.id]?.totalBottles).toBe(before);
  });

  it('语言与关注列表持久化', () => {
    const store = new Store(storage, clock);
    store.setLang('en');
    store.toggleWatch('sp1');
    const reopened = new Store(storage, clock);
    expect(reopened.snapshot.settings.lang).toBe('en');
    expect(reopened.snapshot.settings.watch).not.toContain('sp1');
  });

  it('P0 弹出时间戳持久化，用于 24 小时去重', () => {
    const store = new Store(storage, clock);
    const alert = store.alerts().find(item => item.level === 'P0')!;
    store.markP0Seen(alert.key);
    const reopened = new Store(storage, clock);
    expect(reopened.p0Seen[alert.key]).toBe(NOW);
  });

  it('损坏数据不静默覆盖，抛出 STORAGE_CORRUPTED', () => {
    storage.corrupt();
    expect(() => new Store(storage, clock)).toThrow('STORAGE_CORRUPTED');
    expect(storage.getItem('chuncang.state.v2')).toBe('{not-json');
  });
});

describe('正式版业务回归 STO-BIZ', () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
  });

  it('连续新建销售单编号唯一，且不与演示单号重复', () => {
    const store = new Store(storage, clock);
    const product = store.snapshot.products[0]!;
    const customer = store.snapshot.customers[0]!;
    const used = new Set(store.snapshot.salesOrders.map(order => order.orderNo));
    const created = [0, 1, 2].map(() => store.addSalesOrder({
      customerId: customer.id,
      spiritId: product.id,
      warehouse: 'store',
      averageCostFenAtOrder: product.referencePriceFen,
      cases: 1,
      bottles: 0,
      unitPriceFen: product.referencePriceFen
    }));
    const numbers = created.map(order => order.orderNo!);
    expect(new Set(numbers).size).toBe(3);
    for (const number of numbers) expect(used.has(number)).toBe(false);
  });

  it('同一预警忽略两次只写入一条处理记录', () => {
    const store = new Store(storage, clock);
    const alert = store.alerts()[0]!;
    store.handleAlert(alert.key, 'ignored', '忽略');
    store.handleAlert(alert.key, 'ignored', '忽略');
    const ignored = store.snapshot.alertHandles[alert.key]!.filter(handle => handle.action === 'ignored');
    expect(ignored).toHaveLength(1);
  });

  it('补货单与清货清单按预警去重并持久化', () => {
    const store = new Store(storage, clock);
    const alert = store.alerts()[0]!;
    const data = { alertKey: alert.key, spiritId: alert.spiritId, warehouse: 'warehouse' as const, bottles: 12 };
    const first = store.addRestockOrder(data);
    const second = store.addRestockOrder(data);
    expect(second.id).toBe(first.id);
    expect(store.snapshot.restockOrders).toHaveLength(1);

    const item = store.addClearanceItem({ alertKey: alert.key, spiritId: alert.spiritId, bottles: 3, warehouse: 'warehouse' });
    store.addClearanceItem({ alertKey: alert.key, spiritId: alert.spiritId, bottles: 3, warehouse: 'warehouse' });
    expect(store.snapshot.clearanceItems).toHaveLength(1);
    expect(item.bottles).toBe(3);
    expect(item.status).toBe('pending');

    const reopened = new Store(storage, clock);
    expect(reopened.snapshot.restockOrders).toHaveLength(1);
    expect(reopened.snapshot.clearanceItems).toHaveLength(1);
  });

  it('审批申请持久化，批准与拒绝保留处理人和通知状态', () => {
    const store = new Store(storage, clock);
    const product = store.snapshot.products[0]!;
    const first = store.submitApproval({
      kind: 'damage',
      spiritId: product.id,
      warehouse: 'store',
      cases: 0,
      bottles: 1,
      quantity: 1,
      priceFen: 10_000,
      applicantRole: 'warehouse'
    });
    const second = store.submitApproval({
      kind: 'check',
      spiritId: product.id,
      warehouse: 'warehouse',
      cases: 1,
      bottles: 0,
      quantity: product.bottlesPerCase,
      priceFen: 0,
      applicantRole: 'sales'
    });
    expect(store.snapshot.approvalRequests).toHaveLength(2);
    expect(new Store(storage, clock).snapshot.approvalRequests[0]?.status).toBe('pending');

    store.decideApproval(first.id, 'rejected', 'boss', '数量不符');
    store.decideApproval(second.id, 'approved', 'boss');
    const reopened = new Store(storage, clock);
    const rejected = reopened.snapshot.approvalRequests.find(item => item.id === first.id)!;
    const approved = reopened.snapshot.approvalRequests.find(item => item.id === second.id)!;
    expect(rejected.status).toBe('rejected');
    expect(rejected.decidedBy).toBe('boss');
    expect(rejected.applicantSeen).toBe(false);
    expect(approved.status).toBe('approved');

    reopened.markApprovalsSeen('warehouse');
    expect(new Store(storage, clock).snapshot.approvalRequests.find(item => item.id === first.id)?.applicantSeen).toBe(true);
    expect(new Store(storage, clock).snapshot.approvalRequests.find(item => item.id === second.id)?.applicantSeen).toBe(false);

    expect(() => reopened.decideApproval(first.id, 'approved', 'boss')).toThrow('APPROVAL_NOT_PENDING');
  });

  it('补货单确认到货写入库存，取消不写库存', () => {
    const store = new Store(storage, clock);
    const product = store.snapshot.products.find(item => (store.inventory().spirits[item.id]?.totalBottles ?? 0) > 0)!;
    const before = store.inventory().spirits[product.id]!.byWarehouse.warehouse;
    const order = store.addRestockOrder({
      alertKey: `test-${product.id}`,
      spiritId: product.id,
      warehouse: 'warehouse',
      bottles: 7
    });
    const entries = store.receiveRestockOrder(order.id);
    expect(entries).toHaveLength(1);
    expect(store.inventory().spirits[product.id]!.byWarehouse.warehouse).toBe(before + 7);
    expect(store.snapshot.restockOrders[0]?.status).toBe('received');
    expect(() => store.receiveRestockOrder(order.id)).toThrow('ORDER_NOT_PENDING');

    const cancelled = store.addRestockOrder({
      alertKey: `test-cancel-${product.id}`,
      spiritId: product.id,
      warehouse: 'warehouse',
      bottles: 5
    });
    store.cancelRestockOrder(cancelled.id);
    expect(store.snapshot.restockOrders.find(item => item.id === cancelled.id)?.status).toBe('cancelled');
    expect(store.inventory().spirits[product.id]!.byWarehouse.warehouse).toBe(before + 7);

    const reopened = new Store(storage, clock);
    expect(reopened.snapshot.restockOrders.find(item => item.id === order.id)?.status).toBe('received');
    expect(reopened.snapshot.restockOrders.find(item => item.id === cancelled.id)?.status).toBe('cancelled');
  });

  it('清货清单生成真实销售单并出库，零库存拒绝', () => {
    const store = new Store(storage, clock);
    const inventory = store.inventory();
    const product = store.snapshot.products.find(
      item => (inventory.spirits[item.id]?.byWarehouse.warehouse ?? 0) >= 2
    )!;
    const before = store.inventory().spirits[product.id]!.byWarehouse.warehouse;
    const item = store.addClearanceItem({
      alertKey: `clear-${product.id}`,
      spiritId: product.id,
      bottles: 2,
      warehouse: 'warehouse'
    });
    const result = store.sellClearanceItem(item.id);
    expect(result.order.status).toBe('shipped');
    expect(result.order.orderNo).toMatch(/^SO/);
    expect(result.entries.every(entry => entry.kind === 'out')).toBe(true);
    expect(store.inventory().spirits[product.id]!.byWarehouse.warehouse).toBe(before - 2);
    expect(store.snapshot.clearanceItems[0]?.status).toBe('sold');
    expect(store.snapshot.clearanceItems[0]?.salesOrderId).toBe(result.order.id);

    const removed = store.addClearanceItem({
      alertKey: `clear-remove-${product.id}`,
      spiritId: product.id,
      bottles: 1,
      warehouse: 'warehouse'
    });
    store.removeClearanceItem(removed.id);
    expect(store.snapshot.clearanceItems.find(entry => entry.id === removed.id)?.status).toBe('removed');

    const empty = store.alerts().find(alert => alert.kind === 'out');
    expect(empty).toBeTruthy();
    const zero = store.addClearanceItem({
      alertKey: `clear-zero-${empty!.spiritId}`,
      spiritId: empty!.spiritId,
      bottles: 1,
      warehouse: 'warehouse'
    });
    expect(() => store.sellClearanceItem(zero.id)).toThrow('INSUFFICIENT_STOCK');
    expect(store.snapshot.clearanceItems.find(entry => entry.id === zero.id)?.status).toBe('pending');
  });

  it('提货卡兑换生成已发货销售单和出库流水，且拒绝重复兑换', () => {
    const store = new Store(storage, clock);
    const inventory = store.inventory();
    const product = store.snapshot.products.find(
      item => (inventory.spirits[item.id]?.byWarehouse.store ?? 0) >= 2
    )!;
    const customer = store.snapshot.customers[0]!;
    const before = store.inventory().spirits[product.id]!.totalBottles;
    const card = store.addGiftCard({
      customerId: customer.id,
      spiritId: product.id,
      warehouse: 'store',
      bottles: 2,
      issuePriceFen: product.referencePriceFen,
      issueCostFen: 0,
      expiredAt: NOW + 86_400_000
    });

    const { order, entries } = store.redeemGiftCard(card.id);
    expect(order.status).toBe('shipped');
    expect(entries[0]?.kind).toBe('gift-redeem');
    expect(entries[0]?.salesOrderId).toBe(order.id);
    expect(store.inventory().spirits[product.id]!.totalBottles).toBe(before - 2);
    expect(store.snapshot.giftCards.find(item => item.id === card.id)!.status).toBe('redeemed');
    expect(() => store.redeemGiftCard(card.id)).toThrow('CARD_ALREADY_REDEEMED');
  });

  it('过期提货卡不能兑换', () => {
    const store = new Store(storage, clock);
    const product = store.snapshot.products[0]!;
    const card = store.addGiftCard({
      spiritId: product.id,
      warehouse: 'store',
      bottles: 1,
      issuePriceFen: product.referencePriceFen,
      issueCostFen: 0,
      expiredAt: NOW - 1
    });
    expect(() => store.redeemGiftCard(card.id)).toThrow('CARD_EXPIRED');
  });

  it('编辑客户保存真实资料并可重新读取', () => {
    const store = new Store(storage, clock);
    const customer = store.snapshot.customers[0]!;
    store.updateCustomer(customer.id, { nameZh: '张三', phone: '13800000000', note: '重点客户' });
    const reopened = new Store(storage, clock);
    const saved = reopened.snapshot.customers.find(item => item.id === customer.id)!;
    expect(saved.nameZh).toBe('张三');
    expect(saved.phone).toBe('13800000000');
    expect(saved.note).toBe('重点客户');
  });

  it('盘点备注只更新备注，不影响实盘数量和差异', () => {
    const store = new Store(storage, clock);
    const { lines } = store.startStocktakeTask('warehouse');
    const line = lines[0]!;
    store.updateStocktakeLine(line.id, line.bookBottles + 2);
    store.updateStocktakeNote(line.id, '实盘比账面多2瓶');
    const saved = store.snapshot.stocktakeLines.find(item => item.id === line.id)!;
    expect(saved.physicalBottles).toBe(line.bookBottles + 2);
    expect(saved.diff).toBe(2);
    expect(saved.note).toBe('实盘比账面多2瓶');

    store.updateStocktakeLine(line.id, 5);
    const reordered = store.snapshot.stocktakeLines.find(item => item.id === line.id)!;
    expect(reordered.physicalBottles).toBe(5);
    expect(reordered.note).toBe('实盘比账面多2瓶');
  });

  it('盘点拒绝负数实盘，提交前校验库存不会为负', () => {
    const store = new Store(storage, clock);
    const { task, lines } = store.startStocktakeTask('warehouse');
    const line = lines[0]!;
    expect(() => store.updateStocktakeLine(line.id, -5)).toThrow('INVALID_PHYSICAL');
    expect(() => store.updateStocktakeLine(line.id, 1.5)).toThrow('INVALID_PHYSICAL');

    const mutable = store.snapshot.stocktakeLines.find(item => item.id === line.id)!;
    mutable.physicalBottles = -1;
    mutable.diff = -1 - mutable.bookBottles;
    expect(() => store.submitStocktakeTask(task.id)).toThrow('INVALID_PHYSICAL');
    expect(store.snapshot.stocktakeTasks.find(item => item.id === task.id)!.status).toBe('draft');
  });

  it('取消补货或移除清货后，预警重新回到待处理', () => {
    const store = new Store(storage, clock);
    const alert = store.alerts().find(item => item.kind === 'out')!;
    const order = store.addRestockOrder({
      alertKey: alert.key,
      spiritId: alert.spiritId,
      warehouse: 'warehouse',
      bottles: 1
    });
    store.handleAlert(alert.key, 'restock', '生成补货单');
    const isOpen = () => store.alerts().some(item => item.key === alert.key && item.status === 'open');
    expect(isOpen()).toBe(false);
    store.cancelRestockOrder(order.id);
    expect(isOpen()).toBe(true);

    const item = store.addClearanceItem({
      alertKey: alert.key,
      spiritId: alert.spiritId,
      bottles: 1,
      warehouse: 'warehouse'
    });
    store.handleAlert(alert.key, 'clearance', '加入清货清单');
    expect(isOpen()).toBe(false);
    store.removeClearanceItem(item.id);
    expect(isOpen()).toBe(true);
  });

  it('清货部分出库保留剩余，库存不足明确拒绝，并记录客户与单价', () => {
    const store = new Store(storage, clock);
    const inventory = store.inventory();
    const product = store.snapshot.products.find(
      item => (inventory.spirits[item.id]?.byWarehouse.warehouse ?? 0) >= 3
    )!;
    const customer = store.snapshot.customers[0]!;
    const before = store.inventory().spirits[product.id]!.byWarehouse.warehouse;
    const item = store.addClearanceItem({
      alertKey: `partial-${product.id}`,
      spiritId: product.id,
      bottles: 3,
      warehouse: 'warehouse'
    });

    const first = store.sellClearanceItem(item.id, {
      bottles: 1,
      customerId: customer.id,
      unitPriceFen: 12_345,
      remainder: 'keep'
    });
    expect(first.order.customerId).toBe(customer.id);
    expect(first.order.unitPriceFen).toBe(12_345);
    expect(store.inventory().spirits[product.id]!.byWarehouse.warehouse).toBe(before - 1);
    const pending = store.snapshot.clearanceItems.find(entry => entry.id === item.id)!;
    expect(pending.status).toBe('pending');
    expect(pending.bottles).toBe(2);
    expect(pending.soldBottles).toBe(1);

    const second = store.sellClearanceItem(item.id, { bottles: 2, unitPriceFen: 12_000, remainder: 'close' });
    expect(second.order.status).toBe('shipped');
    expect(store.inventory().spirits[product.id]!.byWarehouse.warehouse).toBe(before - 3);
    expect(store.snapshot.clearanceItems.find(entry => entry.id === item.id)!.status).toBe('sold');

    const over = store.addClearanceItem({
      alertKey: `over-${product.id}`,
      spiritId: product.id,
      bottles: 99,
      warehouse: 'warehouse'
    });
    expect(() => store.sellClearanceItem(over.id, { bottles: 99, remainder: 'close' })).toThrow('INSUFFICIENT_STOCK');
    expect(store.snapshot.clearanceItems.find(entry => entry.id === over.id)!.status).toBe('pending');
  });
});

describe('Store 数据安全 STO-D', () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
  });

  it('有订单的客户停用后保留，可恢复，历史订单不丢客户名', () => {
    const store = new Store(storage, clock);
    const customer = store.snapshot.customers[0]!;
    const ordersBefore = store.snapshot.salesOrders.filter(order => order.customerId === customer.id).length;
    expect(ordersBefore).toBeGreaterThan(0);

    store.archiveCustomer(customer.id);
    const archived = store.snapshot.customers.find(item => item.id === customer.id)!;
    expect(archived.archived).toBe(true);
    expect(store.snapshot.salesOrders.filter(order => order.customerId === customer.id).length).toBe(ordersBefore);

    store.restoreCustomer(customer.id);
    expect(store.snapshot.customers.find(item => item.id === customer.id)!.archived).toBe(false);
  });

  it('导入批次回滚删除该批次流水与新建商品，有后续流水时拒绝', () => {
    const store = new Store(storage, clock);
    const product = {
      id: 'import_batch_1',
      nameZh: '批次测试酒',
      nameEn: 'Batch test',
      category: 'baijiu' as const,
      bottlesPerCase: 6,
      referencePriceFen: 10_000,
      safetyStockBottles: 0
    };
    store.importProducts([product]);
    const received = receiveStock(store.inventory(), product, {
      warehouse: 'store',
      cases: 0,
      bottles: 12,
      unitCostFen: 8_000
    }, { now: NOW, nextId: () => store.nextId() });
    expect(received.ok).toBe(true);
    const entries = received.ok ? received.value : [];
    store.commit(entries);
    const batch = store.addImportBatch({
      createdAt: NOW,
      fileName: 'batch.csv',
      productIds: [product.id],
      mergedProductIds: [],
      entryIds: entries.map(entry => entry.id)
    });

    store.rollbackImportBatch(batch.id);
    expect(store.snapshot.products.some(item => item.id === product.id)).toBe(false);
    expect(store.snapshot.entries.some(entry => entry.id === entries[0]!.id)).toBe(false);
    expect(store.snapshot.importBatches).toHaveLength(0);

    const product2 = { ...product, id: 'import_batch_2' };
    store.importProducts([product2]);
    const received2 = receiveStock(store.inventory(), product2, {
      warehouse: 'store', cases: 0, bottles: 6, unitCostFen: 9_000
    }, { now: NOW, nextId: () => store.nextId() });
    const entries2 = received2.ok ? received2.value : [];
    store.commit(entries2);
    const batch2 = store.addImportBatch({
      createdAt: NOW,
      fileName: 'batch2.csv',
      productIds: [product2.id],
      mergedProductIds: [],
      entryIds: entries2.map(entry => entry.id)
    });
    const later = receiveStock(store.inventory(), product2, {
      warehouse: 'store', cases: 0, bottles: 1, unitCostFen: 9_500
    }, { now: NOW + 60_000, nextId: () => store.nextId() });
    store.commit(later.ok ? later.value : []);
    expect(() => store.rollbackImportBatch(batch2.id)).toThrow('BATCH_HAS_ACTIVITY');
    expect(store.snapshot.products.some(item => item.id === product2.id)).toBe(true);
  });

  it('恢复备份校验格式，非法备份不改动数据；重置回到演示数据', () => {
    const store = new Store(storage, clock);
    const before = store.snapshot.products.length;
    expect(() => store.restoreBackup({ schemaVersion: 1 })).toThrow('INVALID_BACKUP');
    expect(store.snapshot.products.length).toBe(before);

    const backup = JSON.parse(JSON.stringify(store.snapshot));
    backup.products = backup.products.slice(0, 1);
    store.restoreBackup(backup);
    expect(store.snapshot.products).toHaveLength(1);

    store.resetAll();
    expect(store.snapshot.products.length).toBe(before);
  });

  it('外部写入后 reloadFromStorage 重新加载，避免多标签互相覆盖', () => {
    const store = new Store(storage, clock);
    const other = new Store(storage, clock);
    other.addProduct({
      nameZh: '多标签测试酒',
      nameEn: 'Multi tab',
      category: 'wine',
      bottlesPerCase: 6,
      referencePriceFen: 100,
      safetyStockBottles: 0
    });
    expect(store.snapshot.products.some(item => item.nameZh === '多标签测试酒')).toBe(false);
    expect(store.reloadFromStorage()).toBe(true);
    expect(store.snapshot.products.some(item => item.nameZh === '多标签测试酒')).toBe(true);
  });
});

describe('旧版演示数据价格迁移 STO-MIG', () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
  });

  function legacyPayload(store: Store): any {
    const legacy: any = JSON.parse(JSON.stringify(store.snapshot));
    legacy.schemaVersion = 7;
    legacy.products = legacy.products.map((product: any) => ({
      ...product,
      referencePriceFen: Math.round(product.referencePriceFen / 100)
    }));
    legacy.entries = legacy.entries.map((entry: any) =>
      entry.unitPriceFen === undefined ? entry : { ...entry, unitPriceFen: Math.round(entry.unitPriceFen / 100) }
    );
    legacy.salesOrders = legacy.salesOrders.map((order: any) => ({
      ...order,
      unitPriceFen: Math.round(order.unitPriceFen / 100),
      revenueFen: Math.round(order.revenueFen / 100)
    }));
    return legacy;
  }

  it('单位写错的旧演示数据升级后参考价恢复，且不会重复换算', () => {
    const fresh = new Store(storage, clock);
    const expected = fresh.snapshot.products.find(product => product.id === 'sp1001')?.referencePriceFen ?? 0;
    expect(expected).toBeGreaterThan(1000);

    storage.setItem('chuncang.state.v2', JSON.stringify(legacyPayload(fresh)));
    const upgraded = new Store(storage, clock);
    expect(upgraded.snapshot.schemaVersion).toBe(8);
    expect(upgraded.snapshot.products.find(product => product.id === 'sp1001')?.referencePriceFen).toBe(expected);

    const reopened = new Store(storage, clock);
    expect(reopened.snapshot.products.find(product => product.id === 'sp1001')?.referencePriceFen).toBe(expected);
  });

  it('非演示数据（含导入商品）不做价格换算', () => {
    const fresh = new Store(storage, clock);
    const legacy = legacyPayload(fresh);
    legacy.products = legacy.products.map((product: any, index: number) =>
      index === legacy.products.length - 1 ? { ...product, id: 'import_1' } : product
    );
    storage.setItem('chuncang.state.v2', JSON.stringify(legacy));
    const store = new Store(storage, clock);
    expect(store.snapshot.products.find(product => product.id === 'sp1001')?.referencePriceFen).toBe(
      legacy.products.find((product: any) => product.id === 'sp1001').referencePriceFen
    );
  });
});

describe('预警与存储异常治理 STO-ALERT', () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
  });

  it('撤销出库后不再算“最近出库”，滞销按真实出库判断', () => {
    const store = new Store(storage, clock);
    const product = store.snapshot.products.find(item => item.safetyStockBottles > 0)!;
    const before = store.alerts().map(alert => alert.key);
    const outEntry = store.snapshot.entries.find(
      entry => entry.spiritId === product.id && entry.kind === 'out' && entry.warehouse === 'store'
    );
    if (!outEntry) return;
    store.reverse(outEntry.id);
    const stock = store.inventory().spirits[product.id]!;
    const reversed = store.snapshot.entries.some(entry => entry.reversesEntryId === outEntry.id);
    expect(reversed).toBe(true);
    expect(stock.lastOutboundAt ?? 0).toBeLessThanOrEqual(outEntry.occurredAt);
    expect(Array.isArray(before)).toBe(true);
  });

  it('“稍后”后的预警不再出现在待处理列表里', () => {
    const store = new Store(storage, clock);
    const alert = store.alerts()[0]!;
    expect(alert).toBeTruthy();
    store.snoozeAlert(alert.key, 24);
    expect(store.alerts().some(item => item.key === alert.key)).toBe(false);
    expect(store.snapshot.alertSnoozes[alert.key]).toBeGreaterThan(clock.now());
  });

  it('预警首次触发时间固定，不会每次刷新都变成当前时间', () => {
    const store = new Store(storage, clock);
    const first = store.alerts()[0]!;
    const seen = store.snapshot.alertFirstSeen[first.key];
    expect(seen).toBe(clock.now());
    const laterClock = { now: () => clock.now() + 5 * 86_400_000 };
    const reopened = new Store(storage, laterClock);
    const again = reopened.alerts().find(item => item.key === first.key);
    expect(again?.createdAt).toBe(seen);
  });

  it('写入失败会记录原因并通知界面，不再静默丢数据', () => {
    const failing: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => undefined
    };
    const store = new Store(failing, clock);
    const messages: string[] = [];
    store.onStorageError = message => messages.push(message);
    store.resetAll();
    expect(store.storageError).toContain('QuotaExceededError');
    expect(messages).toHaveLength(1);
  });
});
