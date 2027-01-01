import { evaluateInventoryAlerts, sortAlerts, type AlertStatus, type InventoryAlert } from '../domain/alerts';
import { projectInventory } from '../domain/inventory-projector';
import { resolveReverseMode, reverseEntry, issueStock, receiveStock, redeemGiftCard as buildGiftRedemption } from '../domain/inventory-commands';
import type {
  AlertHandle,
  AlertRule,
  ApprovalRequest,
  ApprovalStatus,
  ClearanceItem,
  Clock,
  Customer,
  GiftCard,
  Inventory,
  LedgerEntry,
  Product,
  RestockOrder,
  SalesOrder,
  SellableWarehouse,
  StocktakeLine,
  StocktakeTask,
  StoreAlertConfig,
  UserRole
} from '../domain/models';
import { buildSeedLedger } from '../data/demo-ledger';
import { demoProducts, demoCustomers, demoSalesOrders, demoGiftCards } from '../data/demo';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface Settings {
  lang: 'zh' | 'en';
  watch: string[];
}

export interface ImportBatch {
  id: string;
  createdAt: number;
  fileName: string;
  productIds: string[];
  mergedProductIds: string[];
  entryIds: string[];
}

export interface AppState {
  schemaVersion: number;
  products: Product[];
  entries: LedgerEntry[];
  customers: Customer[];
  salesOrders: SalesOrder[];
  giftCards: GiftCard[];
  restockOrders: RestockOrder[];
  clearanceItems: ClearanceItem[];
  approvalRequests: ApprovalRequest[];
  importBatches: ImportBatch[];
  stocktakeTasks: StocktakeTask[];
  stocktakeLines: StocktakeLine[];
  /** 门店级预警规则覆盖 */
  alertConfigs: StoreAlertConfig[];
  /** 处理记录：alertKey → AlertHandle[] */
  alertHandles: Record<string, AlertHandle[]>;
  /** 预警“稍后”到什么时候（毫秒时间戳） */
  alertSnoozes: Record<string, number>;
  /** 预警首次触发时间，用于展示真实发生时间 */
  alertFirstSeen: Record<string, number>;
  settings: Settings;
  acknowledged: Record<string, number>;
  p0Seen: Record<string, number>;
  demandBottles: Record<string, number>;
  seq: number;
}

export const STORAGE_KEY = 'chuncang.state.v2';

function computeDemandBottles(
  products: readonly Product[],
  entries: readonly LedgerEntry[],
  now: number
): Record<string, number> {
  const DAY = 86_400_000;
  const WINDOW = 30 * DAY;
  const cutoff = now - WINDOW;
  const outBySpirit = new Map<string, number>();
  for (const e of entries) {
    if (e.kind !== 'out' || e.occurredAt < cutoff) continue;
    outBySpirit.set(e.spiritId, (outBySpirit.get(e.spiritId) ?? 0) + Math.abs(e.bottlesDelta));
  }
  const res: Record<string, number> = {};
  for (const p of products) {
    const total = outBySpirit.get(p.id) ?? 0;
    const demand = Math.ceil(total * 14 / 30) + p.safetyStockBottles;
    if (demand > 0) res[p.id] = demand;
  }
  return res;
}

function seed(now: number): AppState {
  const products = demoProducts;
  const entries = buildSeedLedger(products, now);
  const customers = demoCustomers(now);
  const salesOrders = demoSalesOrders(products, customers, entries, now);
  const giftCards = demoGiftCards(products, entries, now);
  return {
    schemaVersion: 8,
    products,
    entries,
    customers,
    salesOrders,
    giftCards,
    restockOrders: [],
    clearanceItems: [],
    approvalRequests: [],
    importBatches: [],
    stocktakeTasks: [],
    stocktakeLines: [],
    alertConfigs: [],
    alertHandles: {},
    alertSnoozes: {},
    alertFirstSeen: {},
    settings: { lang: 'zh', watch: ['sp1', 'sp2'] },
    acknowledged: {},
    p0Seen: {},
    demandBottles: computeDemandBottles(products, entries, now),
    seq: 0
  };
}

function isValidState(value: unknown): value is AppState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<AppState>;
  return (
    (state.schemaVersion === 6 || state.schemaVersion === 7 || state.schemaVersion === 8) &&
    Array.isArray(state.products) &&
    Array.isArray(state.entries) &&
    Array.isArray(state.customers) &&
    Array.isArray(state.salesOrders) &&
    Array.isArray(state.giftCards) &&
    Array.isArray(state.stocktakeTasks) &&
    Array.isArray(state.stocktakeLines) &&
    Array.isArray(state.alertConfigs) &&
    !!state.alertHandles &&
    typeof state.seq === 'number' &&
    !!state.settings
  );
}

const DEMO_PRODUCT_ID = /^sp\d+$/;

/** 早期演示数据把“元”直接当“分”存了参考售价，只有整套演示数据才做换算 */
function isDemoCatalog(products: readonly Product[]): boolean {
  return products.length >= 500 && products.every(product => DEMO_PRODUCT_ID.test(product.id));
}

/** v8 迁移：修正演示数据参考售价单位，并同步按参考价生成的销售金额 */
function migrateDemoPrices(state: AppState): AppState {
  if (!isDemoCatalog(state.products)) return state;
  const products = state.products.map(product => ({
    ...product,
    referencePriceFen: product.referencePriceFen * 100
  }));
  const entries = state.entries.map(entry => {
    if (entry.kind !== 'out' || entry.unitPriceFen === undefined) return entry;
    const unitPriceFen = entry.unitPriceFen * 100;
    return {
      ...entry,
      unitPriceFen,
      grossProfitFen: unitPriceFen * Math.abs(entry.bottlesDelta) - (entry.cogsFen ?? 0)
    };
  });
  const salesOrders = state.salesOrders.map(order => {
    const unitPriceFen = order.unitPriceFen * 100;
    const revenueFen = order.revenueFen * 100;
    return {
      ...order,
      unitPriceFen,
      revenueFen,
      grossProfitFen: revenueFen - order.cogsFen
    };
  });
  const giftCards = state.giftCards.map(card => ({
    ...card,
    issuePriceFen: card.issuePriceFen * 100,
    issueCostFen: card.issueCostFen * 100
  }));
  return { ...state, products, entries, salesOrders, giftCards };
}

function normalizeState(parsed: AppState): AppState {
  const upgraded = parsed.schemaVersion < 8 ? migrateDemoPrices(parsed) : parsed;
  return {
    ...upgraded,
    schemaVersion: 8,
    p0Seen: upgraded.p0Seen ?? {},
    demandBottles: upgraded.demandBottles ?? {},
    restockOrders: (upgraded.restockOrders ?? []).map(order => ({
      ...order,
      status: order.status ?? 'pending'
    })),
    clearanceItems: (upgraded.clearanceItems ?? []).map(item => ({
      ...item,
      warehouse: item.warehouse ?? 'warehouse',
      status: item.status ?? 'pending'
    })),
    approvalRequests: upgraded.approvalRequests ?? [],
    importBatches: upgraded.importBatches ?? [],
    alertSnoozes: upgraded.alertSnoozes ?? {},
    alertFirstSeen: upgraded.alertFirstSeen ?? {}
  };
}

export class Store {
  private state: AppState;
  private listeners = new Set<() => void>();

  constructor(
    private readonly storage: StorageLike | null,
    private readonly clock: Clock
  ) {
    this.state = this.load();
  }

  private load(): AppState {
    const raw = this.storage?.getItem(STORAGE_KEY);
    if (!raw) return seed(this.clock.now());
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isValidState(parsed)) return normalizeState(parsed);
    } catch {
      // 损坏数据不静默覆盖，保留原文由界面提示恢复
      throw new Error('STORAGE_CORRUPTED');
    }
    return seed(this.clock.now());
  }

  /** 其他标签页写入后重新加载，不反向写回以避免覆盖 */
  reloadFromStorage(): boolean {
    try {
      this.state = this.load();
      for (const listener of this.listeners) listener();
      return true;
    } catch {
      return false;
    }
  }

  /** 从备份 JSON 恢复全部业务数据 */
  restoreBackup(value: unknown): void {
    if (!isValidState(value)) throw new Error('INVALID_BACKUP');
    this.state = normalizeState(value);
    this.emit();
  }

  /** 重置为演示数据（需用户明确确认） */
  resetAll(): void {
    this.state = seed(this.clock.now());
    this.emit();
  }

  // ===== 导入批次与回滚 =====

  addImportBatch(batch: Omit<ImportBatch, 'id'>): ImportBatch {
    const record: ImportBatch = { id: `ib${this.nextId()}`, ...batch };
    this.state.importBatches = [record, ...this.state.importBatches];
    this.emit();
    return record;
  }

  /** 回滚导入：仅当批次涉及的商品没有后续流水时允许，避免破坏后续业务 */
  rollbackImportBatch(id: string): void {
    const batch = this.state.importBatches.find(item => item.id === id);
    if (!batch) throw new Error('BATCH_NOT_FOUND');
    const entryIds = new Set(batch.entryIds);
    const affected = [...batch.productIds, ...batch.mergedProductIds];
    const hasLaterActivity = this.state.entries.some(entry =>
      affected.includes(entry.spiritId) && !entryIds.has(entry.id) && entry.occurredAt > batch.createdAt
    );
    if (hasLaterActivity) throw new Error('BATCH_HAS_ACTIVITY');
    this.state.entries = this.state.entries.filter(entry => !entryIds.has(entry.id));
    const newProductIds = new Set(batch.productIds);
    this.state.products = this.state.products.filter(product => !newProductIds.has(product.id));
    this.state.importBatches = this.state.importBatches.filter(item => item.id !== id);
    this.emit();
  }

  get snapshot(): AppState {
    return this.state;
  }

  inventory(entries: readonly LedgerEntry[] = this.state.entries): Inventory {
    return projectInventory(entries);
  }

  alerts(now = this.clock.now(), storeId: SellableWarehouse | 'global' = 'global'): InventoryAlert[] {
    // 1. 合并规则覆盖（先 global，再具体 storeId）
    const globalOverride = this.state.alertConfigs.filter(c => c.storeId === 'global');
    const storeOverride = this.state.alertConfigs.filter(c => c.storeId === storeId);
    const mergedOverrides: Record<string, Partial<AlertRule>> = {};
    for (const c of globalOverride) mergedOverrides[c.ruleKey] = {
      thresholdValue: c.thresholdValue,
      defaultLevel: c.defaultLevel,
      enabled: c.enabled
    };
    for (const c of storeOverride) mergedOverrides[c.ruleKey] = {
      ...mergedOverrides[c.ruleKey],
      thresholdValue: c.thresholdValue,
      defaultLevel: c.defaultLevel,
      enabled: c.enabled
    };
    // 2. 只有仍然有效的处理动作才关闭预警：
    //    忽略 = 永久忽略；补货单待处理、清货项待处理 = 暂时关闭；
    //    取消补货 / 移除清货 / 到货 / 已清货 / 仅调拨或改阈值后，重新按当前库存判断。
    const handledKeys: Record<string, AlertStatus> = {};
    for (const [key, arr] of Object.entries(this.state.alertHandles)) {
      if (arr.length === 0) continue;
      if (arr.some(handle => handle.action === 'ignored')) {
        handledKeys[key] = 'ignored';
        continue;
      }
      const pendingRestock = arr.some(handle => handle.action === 'restock')
        && this.state.restockOrders.some(order => order.alertKey === key && order.status === 'pending');
      const pendingClearance = arr.some(handle => handle.action === 'clearance')
        && this.state.clearanceItems.some(item => item.alertKey === key && item.status === 'pending');
      if (pendingRestock || pendingClearance) handledKeys[key] = 'handled';
    }
    // 3. 调用 evaluateInventoryAlerts（内置 DEFAULT_ALERT_RULES 会被覆盖）
    const evaluated = evaluateInventoryAlerts({
      products: this.state.products,
      inventory: this.inventory(),
      entries: this.state.entries,
      demandBottles: this.state.demandBottles,
      now,
      storeId,
      handledKeys
    });
    // 4. “稍后”中的预警先不打扰；首次触发时间固定下来，不再每次刷新都显示当前时间
    let changed = false;
    const withSince: typeof evaluated = [];
    for (const alert of evaluated) {
      const snoozedUntil = this.state.alertSnoozes[alert.key] ?? 0;
      if (snoozedUntil > now) continue;
      const firstSeen = this.state.alertFirstSeen[alert.key];
      if (firstSeen === undefined) {
        this.state.alertFirstSeen[alert.key] = now;
        changed = true;
        withSince.push(alert);
      } else {
        withSince.push({ ...alert, createdAt: firstSeen });
      }
    }
    if (changed) this.persistQuiet();
    return sortAlerts(withSince);
  }

  /** “稍后”= 暂时不提醒（小时）；到期后重新按当前库存判断 */
  snoozeAlert(key: string, hours: number): void {
    this.state.alertSnoozes = { ...this.state.alertSnoozes, [key]: this.clock.now() + hours * 3_600_000 };
    this.emit();
  }

  // ===== 盘点任务 =====

  /** 开始盘点：自动拉取仓库库存商品，创建 StocktakeTask + StocktakeLine 草稿 */
  startStocktakeTask(warehouse: SellableWarehouse, opts?: { filterCategory?: Product['category']; filterBrand?: string }): { task: StocktakeTask; lines: StocktakeLine[] } {
    const inventory = this.inventory();
    const products = this.state.products.filter(p => {
      if (opts?.filterCategory && p.category !== opts.filterCategory) return false;
      if (opts?.filterBrand && (p.brandZh ?? p.brandEn) !== opts.filterBrand) return false;
      const stock = inventory.spirits[p.id];
      return !!stock && stock.byWarehouse[warehouse] > 0;
    });
    const task: StocktakeTask = {
      id: `st${this.nextId()}`,
      warehouse,
      filterCategory: opts?.filterCategory,
      filterBrand: opts?.filterBrand,
      status: 'draft',
      createdAt: this.clock.now()
    };
    const lines: StocktakeLine[] = products.map(p => {
      const bookBottles = inventory.spirits[p.id]!.byWarehouse[warehouse];
      return {
        id: `sl${this.nextId()}`,
        taskId: task.id,
        spiritId: p.id,
        bookBottles,
        physicalBottles: bookBottles,
        diff: 0
      };
    });
    this.state.stocktakeTasks = [...this.state.stocktakeTasks, task];
    this.state.stocktakeLines = [...this.state.stocktakeLines, ...lines];
    this.emit();
    return { task, lines };
  }

  /** 更新草稿行的实盘数量（前端实时调用，提交前可以反复改） */
  /** 更新草稿行的实盘数量（前端实时调用，提交前可以反复改） */
  updateStocktakeLine(lineId: string, physicalBottles: number, note?: string): void {
    if (!Number.isInteger(physicalBottles) || physicalBottles < 0) throw new Error('INVALID_PHYSICAL');
    this.state.stocktakeLines = this.state.stocktakeLines.map(line =>
      line.id === lineId
        ? { ...line, physicalBottles, diff: physicalBottles - line.bookBottles, note: note ?? line.note }
        : line
    );
    this.emit();
  }

  /** 只更新备注，不改动实盘数量和差异 */
  updateStocktakeNote(lineId: string, note: string): void {
    this.state.stocktakeLines = this.state.stocktakeLines.map(line =>
      line.id === lineId ? { ...line, note } : line
    );
    this.emit();
  }

  /** 提交盘点任务：批量生成 stocktake LedgerEntry（diff !== 0 的行才生成） */
  submitStocktakeTask(taskId: string): LedgerEntry[] {
    const task = this.state.stocktakeTasks.find(t => t.id === taskId);
    if (!task) throw new Error('TASK_NOT_FOUND');
    if (task.status !== 'draft') throw new Error('TASK_NOT_DRAFT');
    const lines = this.state.stocktakeLines.filter(l => l.taskId === taskId);
    const inventory = this.inventory();
    const entries: LedgerEntry[] = [];
    for (const line of lines) {
      if (!Number.isInteger(line.physicalBottles) || line.physicalBottles < 0) throw new Error('INVALID_PHYSICAL');
      const product = this.state.products.find(p => p.id === line.spiritId);
      if (!product) continue;
      const current = inventory.spirits[line.spiritId]?.byWarehouse[task.warehouse] ?? 0;
      if (current + line.diff < 0) throw new Error('STOCK_WOULD_GO_NEGATIVE');
      if (line.diff === 0) continue;
      // 盘盈/盘亏按当前平均成本记账；零库存商品均价为 0，退回参考价，避免盘盈凭空产生浮盈
      const avgCost = inventory.spirits[line.spiritId]?.averageCostFen ?? 0;
      const unitCost = avgCost > 0 ? avgCost : product.referencePriceFen;
      const entry: LedgerEntry = {
        id: `e${this.nextId()}`,
        spiritId: line.spiritId,
        warehouse: task.warehouse,
        kind: 'stocktake',
        bottlesDelta: line.diff,
        costDeltaFen: Math.round(line.diff * unitCost),
        stocktakeTaskId: taskId,
        occurredAt: this.clock.now(),
        ...(line.note ? { note: line.note } : {})
      };
      entries.push(entry);
    }
    task.status = 'submitted';
    task.submittedAt = this.clock.now();
    this.state.stocktakeTasks = [...this.state.stocktakeTasks];
    if (entries.length > 0) this.commit(entries);
    else this.emit();
    return entries;
  }

  /** 非老板盘点提交：只登记为待审批，不修改库存 */
  markStocktakePendingApproval(taskId: string): void {
    const task = this.state.stocktakeTasks.find(t => t.id === taskId);
    if (!task) throw new Error('TASK_NOT_FOUND');
    if (task.status !== 'draft') throw new Error('TASK_NOT_DRAFT');
    task.status = 'submitted';
    task.submittedAt = this.clock.now();
    this.state.stocktakeTasks = [...this.state.stocktakeTasks];
    this.emit();
  }

  // ===== 预警处理 =====

  /** 处理或忽略某条预警，追加一条 AlertHandle */
  handleAlert(key: string, action: AlertHandle['action'], note?: string, handledBy = 'user'): void {
    const existing = this.state.alertHandles[key] ?? [];
    if (action === 'ignored' && existing.some(handle => handle.action === 'ignored')) return;
    const handle: AlertHandle = {
      alertKey: key,
      action,
      note,
      handledAt: this.clock.now(),
      handledBy
    };
    this.state.alertHandles = { ...this.state.alertHandles, [key]: [...existing, handle] };
    this.emit();
  }

  addRestockOrder(data: Omit<RestockOrder, 'id' | 'orderNo' | 'status' | 'createdAt'>): RestockOrder {
    const existing = this.state.restockOrders.find(order => order.alertKey === data.alertKey);
    if (existing) return existing;
    const order: RestockOrder = {
      ...data,
      id: `ro${this.nextId()}`,
      orderNo: `RO${String(this.state.seq).padStart(5, '0')}`,
      status: 'pending',
      createdAt: this.clock.now()
    };
    this.state.restockOrders = [...this.state.restockOrders, order];
    this.emit();
    return order;
  }

  addClearanceItem(data: Omit<ClearanceItem, 'id' | 'createdAt' | 'status'>): ClearanceItem {
    const existing = this.state.clearanceItems.find(item => item.alertKey === data.alertKey && item.status === 'pending');
    if (existing) return existing;
    const item: ClearanceItem = { ...data, id: `cl${this.nextId()}`, status: 'pending', createdAt: this.clock.now() };
    this.state.clearanceItems = [...this.state.clearanceItems, item];
    this.emit();
    return item;
  }

  // ===== 审批中心 =====

  submitApproval(data: Omit<ApprovalRequest, 'id' | 'status' | 'createdAt' | 'applicantSeen'>): ApprovalRequest {
    const request: ApprovalRequest = {
      ...data,
      id: `ap${this.nextId()}`,
      status: 'pending',
      createdAt: this.clock.now(),
      applicantSeen: true
    };
    this.state.approvalRequests = [...this.state.approvalRequests, request];
    this.emit();
    return request;
  }

  decideApproval(
    id: string,
    decision: Exclude<ApprovalStatus, 'pending'>,
    decidedBy: UserRole,
    remark?: string
  ): ApprovalRequest {
    const request = this.state.approvalRequests.find(item => item.id === id);
    if (!request) throw new Error('APPROVAL_NOT_FOUND');
    if (request.status !== 'pending') throw new Error('APPROVAL_NOT_PENDING');
    const decided: ApprovalRequest = {
      ...request,
      status: decision,
      decidedAt: this.clock.now(),
      decidedBy,
      ...(remark ? { remark } : {}),
      applicantSeen: false
    };
    this.state.approvalRequests = this.state.approvalRequests.map(item => (item.id === id ? decided : item));
    this.emit();
    return decided;
  }

  markApprovalsSeen(role: UserRole): void {
    let changed = false;
    this.state.approvalRequests = this.state.approvalRequests.map(item => {
      if (item.applicantRole === role && item.status !== 'pending' && !item.applicantSeen) {
        changed = true;
        return { ...item, applicantSeen: true };
      }
      return item;
    });
    if (changed) this.emit();
  }

  // ===== 补货单后续 =====

  receiveRestockOrder(id: string): LedgerEntry[] {
    const order = this.state.restockOrders.find(item => item.id === id);
    if (!order) throw new Error('ORDER_NOT_FOUND');
    if (order.status !== 'pending') throw new Error('ORDER_NOT_PENDING');
    const product = this.state.products.find(item => item.id === order.spiritId);
    if (!product) throw new Error('PRODUCT_NOT_FOUND');
    const average = this.inventory().spirits[product.id]?.averageCostFen ?? 0;
    const result = receiveStock(
      this.inventory(),
      product,
      {
        warehouse: order.warehouse,
        cases: 0,
        bottles: order.bottles,
        unitCostFen: average > 0 ? average : product.referencePriceFen,
        ...(order.note ? { note: order.note } : {})
      },
      { now: this.clock.now(), nextId: () => this.nextId() }
    );
    if (!result.ok) throw new Error(result.error.code);
    this.commit(result.value);
    this.state.restockOrders = this.state.restockOrders.map(item =>
      item.id === id ? { ...item, status: 'received', receivedAt: this.clock.now() } : item
    );
    this.emit();
    return result.value;
  }

  cancelRestockOrder(id: string): void {
    const order = this.state.restockOrders.find(item => item.id === id);
    if (!order) throw new Error('ORDER_NOT_FOUND');
    if (order.status !== 'pending') throw new Error('ORDER_NOT_PENDING');
    this.state.restockOrders = this.state.restockOrders.map(item =>
      item.id === id ? { ...item, status: 'cancelled', cancelledAt: this.clock.now() } : item
    );
    this.emit();
  }

  // ===== 清货清单后续 =====

  removeClearanceItem(id: string): void {
    const item = this.state.clearanceItems.find(entry => entry.id === id);
    if (!item) throw new Error('ITEM_NOT_FOUND');
    if (item.status !== 'pending') throw new Error('ITEM_NOT_PENDING');
    this.state.clearanceItems = this.state.clearanceItems.map(entry =>
      entry.id === id ? { ...entry, status: 'removed', removedAt: this.clock.now() } : entry
    );
    this.emit();
  }

  /** 清货可出库仓位与当前可用库存（供确认弹窗展示） */
  clearanceSalePreview(id: string): { item: ClearanceItem; product: Product; warehouse: SellableWarehouse; available: number } {
    const item = this.state.clearanceItems.find(entry => entry.id === id);
    if (!item) throw new Error('ITEM_NOT_FOUND');
    const product = this.state.products.find(entry => entry.id === item.spiritId);
    if (!product) throw new Error('PRODUCT_NOT_FOUND');
    const stock = this.inventory().spirits[product.id];
    const warehouses: SellableWarehouse[] = ['store', 'warehouse', 'consignment'];
    const fallback = warehouses.reduce(
      (best, warehouse) => ((stock?.byWarehouse[warehouse] ?? 0) > (stock?.byWarehouse[best] ?? 0) ? warehouse : best),
      warehouses[0]!
    );
    const warehouse = (stock?.byWarehouse[item.warehouse] ?? 0) > 0 ? item.warehouse : fallback;
    return { item, product, warehouse, available: stock?.byWarehouse[warehouse] ?? 0 };
  }

  sellClearanceItem(
    id: string,
    options?: { bottles?: number; customerId?: string; unitPriceFen?: number; remainder?: 'keep' | 'close' }
  ): { order: SalesOrder; entries: LedgerEntry[] } {
    const item = this.state.clearanceItems.find(entry => entry.id === id);
    if (!item) throw new Error('ITEM_NOT_FOUND');
    if (item.status !== 'pending') throw new Error('ITEM_NOT_PENDING');
    const product = this.state.products.find(entry => entry.id === item.spiritId);
    if (!product) throw new Error('PRODUCT_NOT_FOUND');
    const inventory = this.inventory();
    const stock = inventory.spirits[product.id];
    const warehouses: SellableWarehouse[] = ['store', 'warehouse', 'consignment'];
    const fallback = warehouses.reduce(
      (best, warehouse) => ((stock?.byWarehouse[warehouse] ?? 0) > (stock?.byWarehouse[best] ?? 0) ? warehouse : best),
      warehouses[0]!
    );
    const warehouse = (stock?.byWarehouse[item.warehouse] ?? 0) > 0 ? item.warehouse : fallback;
    const available = stock?.byWarehouse[warehouse] ?? 0;
    const bottles = options?.bottles ?? item.bottles;
    if (!Number.isInteger(bottles) || bottles <= 0) throw new Error('INVALID_QUANTITY');
    if (bottles > available || bottles > item.bottles) throw new Error('INSUFFICIENT_STOCK');
    const price = options?.unitPriceFen ?? product.referencePriceFen;
    const result = issueStock(
      inventory,
      product,
      { warehouse, cases: 0, bottles, unitPriceFen: price, note: '清货销售' },
      { now: this.clock.now(), nextId: () => this.nextId() }
    );
    if (!result.ok) throw new Error(result.error.code);
    const order = this.addSalesOrder({
      ...(options?.customerId ? { customerId: options.customerId } : {}),
      spiritId: product.id,
      warehouse,
      averageCostFenAtOrder: stock?.averageCostFen ?? product.referencePriceFen,
      cases: 0,
      bottles,
      unitPriceFen: price,
      note: '清货销售'
    });
    this.shipSalesOrder(order.id, result.value);
    const remainder = options?.remainder ?? 'keep';
    this.state.clearanceItems = this.state.clearanceItems.map(entry => {
      if (entry.id !== id) return entry;
      if (bottles < entry.bottles && remainder === 'keep') {
        return { ...entry, bottles: entry.bottles - bottles, soldBottles: (entry.soldBottles ?? 0) + bottles };
      }
      return {
        ...entry,
        status: 'sold',
        soldAt: this.clock.now(),
        salesOrderId: order.id,
        soldBottles: bottles
      };
    });
    this.emit();
    return { order, entries: result.value };
  }

  /** 设置门店级预警规则覆盖 */
  setAlertConfig(cfg: Omit<StoreAlertConfig, 'updatedAt'>): void {
    const existing = this.state.alertConfigs.find(c => c.storeId === cfg.storeId && c.ruleKey === cfg.ruleKey);
    const merged: StoreAlertConfig = {
      ...cfg,
      updatedAt: this.clock.now()
    };
    if (existing) {
      this.state.alertConfigs = this.state.alertConfigs.map(c =>
        c.storeId === cfg.storeId && c.ruleKey === cfg.ruleKey ? merged : c
      );
    } else {
      this.state.alertConfigs = [...this.state.alertConfigs, merged];
    }
    this.emit();
  }

  addProduct(data: Omit<Product, 'id'>): Product {
    const product: Product = { ...data, id: `p${this.nextId()}` };
    this.state.products = [...this.state.products, product];
    this.emit();
    return product;
  }

  /** 批量导入商品 */
  importProducts(products: Product[]): void {
    const existing = new Set(this.state.products.map(p => p.id));
    const newProducts = products.filter(p => !existing.has(p.id));
    this.state.products = [...this.state.products, ...newProducts];
    this.emit();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private persist(): void {
    this.writeState();
  }

  /** 只写盘、不通知订阅者，用于渲染过程中记录首次触发时间 */
  private persistQuiet(): void {
    this.writeState();
  }

  private writeState(): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(STORAGE_KEY, JSON.stringify(this.state));
      this.storageError = null;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.storageError = message;
      this.onStorageError?.(message);
    }
  }

  /** 最近一次写入失败原因；null 表示正常 */
  storageError: string | null = null;
  onStorageError: ((message: string) => void) | null = null;

  private emit(): void {
    this.persist();
    for (const listener of this.listeners) listener();
  }

  nextId(): string {
    this.state.seq += 1;
    return `e${this.state.seq}`;
  }

  commit(entries: readonly LedgerEntry[]): void {
    this.state.entries = [...this.state.entries, ...entries];
    this.emit();
  }

  reverse(entryId: string): LedgerEntry[] {
    const mode = resolveReverseMode(
      this.state.entries.find(entry => entry.id === entryId)?.occurredAt ?? 0,
      this.clock.now()
    );
    const result = reverseEntry(this.inventory(), this.state.entries, entryId, mode, {
      now: this.clock.now(),
      nextId: () => this.nextId()
    });
    if (!result.ok) throw new Error(result.error.code);
    this.commit(result.value);
    return result.value;
  }

  // ===== 客户 CRUD =====

  addCustomer(data: Omit<Customer, 'id' | 'createdAt'>): Customer {
    const customer: Customer = {
      id: `c${this.nextId()}`,
      createdAt: this.clock.now(),
      ...data
    };
    this.state.customers = [...this.state.customers, customer];
    this.emit();
    return customer;
  }

  updateCustomer(id: string, patch: Partial<Omit<Customer, 'id' | 'createdAt'>>): void {
    this.state.customers = this.state.customers.map(c => (c.id === id ? { ...c, ...patch } : c));
    this.emit();
  }

  deleteCustomer(id: string): void {
    this.state.customers = this.state.customers.filter(c => c.id !== id);
    this.emit();
  }

  /** 停用客户：保留资料与历史订单归属 */
  archiveCustomer(id: string): void {
    this.state.customers = this.state.customers.map(c => (c.id === id ? { ...c, archived: true } : c));
    this.emit();
  }

  restoreCustomer(id: string): void {
    this.state.customers = this.state.customers.map(c => (c.id === id ? { ...c, archived: false } : c));
    this.emit();
  }

  // ===== 销售单 =====

  private nextSalesOrderId(): string {
    let id = '';
    do {
      id = `so${this.nextId()}`;
    } while (this.state.salesOrders.some(order => order.id === id));
    return id;
  }

  private nextSalesOrderNo(): string {
    const used = new Set(this.state.salesOrders.map(order => order.orderNo).filter(Boolean));
    let max = 0;
    for (const orderNo of used) {
      const match = /^SO(\d+)$/.exec(orderNo ?? '');
      if (match) max = Math.max(max, Number(match[1]));
    }
    let next = max + 1;
    let orderNo = `SO${String(next).padStart(5, '0')}`;
    while (used.has(orderNo)) orderNo = `SO${String(++next).padStart(5, '0')}`;
    return orderNo;
  }

  addSalesOrder(order: Omit<SalesOrder, 'id' | 'status' | 'revenueFen' | 'cogsFen' | 'grossProfitFen' | 'createdAt'>): SalesOrder {
    const full: SalesOrder = {
      ...order,
      id: this.nextSalesOrderId(),
      status: 'pending',
      revenueFen: 0,
      cogsFen: 0,
      grossProfitFen: 0,
      createdAt: this.clock.now(),
      orderNo: this.nextSalesOrderNo()
    };
    this.state.salesOrders = [...this.state.salesOrders, full];
    this.emit();
    return full;
  }

  shipSalesOrder(orderId: string, entries: LedgerEntry[]): void {
    const order = this.state.salesOrders.find(o => o.id === orderId);
    if (!order) throw new Error('ORDER_NOT_FOUND');
    if (order.status !== 'pending') throw new Error('ORDER_NOT_PENDING');
    order.status = 'shipped';
    order.shippedAt = this.clock.now();
    // 从 entries 汇总 revenue / cogs / profit
    let revenueFen = 0;
    let cogsFen = 0;
    for (const e of entries) {
      revenueFen += e.unitPriceFen ? e.unitPriceFen * Math.abs(e.bottlesDelta) : 0;
      cogsFen += e.cogsFen ?? 0;
    }
    order.revenueFen = revenueFen;
    order.cogsFen = cogsFen;
    order.grossProfitFen = revenueFen - cogsFen;
    this.state.salesOrders = [...this.state.salesOrders]; // 触发响应更新
    this.commit(entries);
  }

  cancelSalesOrder(orderId: string): void {
    const order = this.state.salesOrders.find(o => o.id === orderId);
    if (!order) throw new Error('ORDER_NOT_FOUND');
    if (order.status !== 'pending') throw new Error('ORDER_NOT_PENDING');
    order.status = 'cancelled';
    this.state.salesOrders = [...this.state.salesOrders];
    this.emit();
  }

  reverseSalesOrder(orderId: string): LedgerEntry[] {
    const order = this.state.salesOrders.find(o => o.id === orderId);
    if (!order) throw new Error('ORDER_NOT_FOUND');
    if (order.status !== 'shipped') throw new Error('ORDER_NOT_SHIPPED');
    const related = this.state.entries.filter(
      e => e.salesOrderId === orderId && e.reversesEntryId === undefined
    );
    if (related.length === 0) throw new Error('NO_SHIPPED_ENTRIES');
    const allReversed: LedgerEntry[] = [];
    for (const entry of related) {
      const mode = resolveReverseMode(entry.occurredAt, this.clock.now());
      const result = reverseEntry(this.inventory(), this.state.entries, entry.id, mode, {
        now: this.clock.now(),
        nextId: () => this.nextId()
      });
      if (!result.ok) throw new Error(result.error.code);
      allReversed.push(...result.value);
    }
    order.status = 'reversed';
    order.reversedAt = this.clock.now();
    this.state.salesOrders = [...this.state.salesOrders];
    this.commit(allReversed);
    return allReversed;
  }

  // ===== 提货卡 =====

  addGiftCard(card: Omit<GiftCard, 'id' | 'status' | 'createdAt'>): GiftCard {
    const full: GiftCard = {
      ...card,
      id: `g${this.nextId()}`,
      status: 'active',
      createdAt: this.clock.now()
    };
    this.state.giftCards = [...this.state.giftCards, full];
    this.emit();
    return full;
  }

  updateGiftCard(id: string, patch: Partial<Omit<GiftCard, 'id' | 'createdAt'>>): void {
    this.state.giftCards = this.state.giftCards.map(g => (g.id === id ? { ...g, ...patch } : g));
    this.emit();
  }

  redeemGiftCard(giftCardId: string): { order: SalesOrder; entries: LedgerEntry[] } {
    const card = this.state.giftCards.find(item => item.id === giftCardId);
    if (!card) throw new Error('CARD_NOT_FOUND');
    if (card.status === 'redeemed') throw new Error('CARD_ALREADY_REDEEMED');
    const now = this.clock.now();
    if (card.status === 'expired' || (card.expiredAt !== undefined && card.expiredAt <= now)) {
      throw new Error('CARD_EXPIRED');
    }
    const product = this.state.products.find(item => item.id === card.spiritId);
    if (!product) throw new Error('PRODUCT_NOT_FOUND');
    const orderId = this.nextSalesOrderId();
    const result = buildGiftRedemption(this.inventory(), product, {
      giftCardId: card.id,
      orderId,
      spiritId: card.spiritId,
      warehouse: card.warehouse,
      bottles: card.bottles,
      unitPriceFen: card.issuePriceFen,
      ...(card.customerId ? { customerId: card.customerId } : {}),
      note: `提货卡 ${card.id} 兑换`
    }, { now, nextId: () => this.nextId() });
    if (!result.ok) throw new Error(result.error.code);

    const revenueFen = result.value.reduce((sum, entry) => sum + (entry.unitPriceFen ?? 0) * Math.abs(entry.bottlesDelta), 0);
    const cogsFen = result.value.reduce((sum, entry) => sum + (entry.cogsFen ?? 0), 0);
    const order: SalesOrder = {
      id: orderId,
      orderNo: this.nextSalesOrderNo(),
      ...(card.customerId ? { customerId: card.customerId } : {}),
      spiritId: card.spiritId,
      warehouse: card.warehouse,
      averageCostFenAtOrder: this.inventory().spirits[card.spiritId]?.averageCostFen ?? 0,
      cases: Math.floor(card.bottles / product.bottlesPerCase),
      bottles: card.bottles % product.bottlesPerCase,
      unitPriceFen: card.issuePriceFen,
      revenueFen,
      cogsFen,
      grossProfitFen: revenueFen - cogsFen,
      status: 'shipped',
      createdAt: now,
      shippedAt: now,
      note: `提货卡 ${card.id} 兑换`
    };
    this.state.salesOrders = [...this.state.salesOrders, order];
    this.state.giftCards = this.state.giftCards.map(item => item.id === card.id
      ? { ...item, status: 'redeemed', redeemedOrderId: orderId, redeemedAt: now }
      : item);
    this.state.entries = [...this.state.entries, ...result.value];
    this.emit();
    return { order, entries: result.value };
  }

  acknowledge(key: string): void {
    this.state.acknowledged = { ...this.state.acknowledged, [key]: this.clock.now() };
    this.emit();
  }

  get p0Seen(): Readonly<Record<string, number>> {
    return this.state.p0Seen;
  }

  markP0Seen(key: string): void {
    this.state.p0Seen = { ...this.state.p0Seen, [key]: this.clock.now() };
    this.emit();
  }

  setLang(lang: 'zh' | 'en'): void {
    this.state.settings = { ...this.state.settings, lang };
    this.emit();
  }

  // ===== 需求 1 & 2：商品变动详情查询 + 调价 =====

  /** 查询某款商品的变动流水，支持日期/类型/仓库筛选 */
  getSpiritEntries(
    spiritId: string,
    opts: { from?: number; to?: number; kinds?: import('../domain/models').LedgerKind[]; warehouse?: import('../domain/models').WarehouseId } = {}
  ): LedgerEntry[] {
    return this.state.entries
      .filter(e => e.spiritId === spiritId)
      .filter(e => opts.from === undefined || e.occurredAt >= opts.from)
      .filter(e => opts.to === undefined || e.occurredAt <= opts.to)
      .filter(e => !opts.kinds || opts.kinds.length === 0 || opts.kinds.includes(e.kind))
      .filter(e => !opts.warehouse || e.warehouse === opts.warehouse)
      .sort((a, b) => b.occurredAt - a.occurredAt);
  }

  /** 调价：改商品 referencePriceFen（展示用售价，不影响实际交易成本） */
  updateProduct(productId: string, patch: Partial<Pick<Product, 'referencePriceFen' | 'safetyStockBottles' | 'nameZh' | 'nameEn' | 'brandZh' | 'brandEn' | 'spec'>>): void {
    const product = this.state.products.find(p => p.id === productId);
    if (!product) throw new Error('PRODUCT_NOT_FOUND');
    this.state.products = this.state.products.map(p => (p.id === productId ? { ...p, ...patch } : p));
    this.emit();
  }

  toggleWatch(spiritId: string): void {
    const watch = this.state.settings.watch.includes(spiritId)
      ? this.state.settings.watch.filter(id => id !== spiritId)
      : [...this.state.settings.watch, spiritId];
    this.state.settings = { ...this.state.settings, watch };
    this.emit();
  }

  resetDemo(): void {
    this.state = seed(this.clock.now());
    this.emit();
  }
}

export function browserStorage(): StorageLike | null {
  try {
    const probe = '__cz_probe__';
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return window.localStorage;
  } catch {
    return null;
  }
}
