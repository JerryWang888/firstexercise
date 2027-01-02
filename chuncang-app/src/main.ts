// 全局角色状态（提前声明供 submitRecord 使用）
type Role = 'boss' | 'sales' | 'warehouse' | 'finance';
var currentRole: Role = (localStorage.getItem('chuncang-role') as Role) || 'boss';
/** 登录云端后角色由账号决定，禁止在本机切换 */
let roleLocked = false;

import { Store, STORAGE_KEY, browserStorage } from './application/store';
import {
  CloudError,
  clearConfig,
  clearSession,
  ensureSession,
  httpFetch,
  loadConfig,
  loadSession,
  loadSyncedVersion,
  pullState,
  pushState,
  saveConfig,
  saveSession,
  saveSyncedVersion,
  signIn,
  validateConfig,
  writeAudit,
  type CloudConfig,
  type CloudSession
} from './application/cloud';
import { marketSeries } from './data/market';
import { adjustStock, arriveFromTransit, issueStock, receiveStock, shipSalesOrder, transferStock } from './domain/inventory-commands';
import { projectReport, startOfDay, startOfMonth, startOfYear, endOfDay, endOfMonth, endOfYear } from './domain/report-projector';
import { pendingBottlesOf } from './domain/sales-orders';
import { yuanToFen } from './domain/money';
import type { ApprovalRequest, Category, Customer, LedgerEntry, Product, SellableWarehouse, UserRole, WarehouseId } from './domain/models';
import {
  activeAlerts,
  alertCardHtml,
  alertListRowHtml,
  alertReason,
  alertRulesHtml,
  alertThresholdText,
  alertTitle,
  brandOf,
  customerHtml,
  detailHtml,
  esc,
  favHtml,
  giftHtml,
  kpiHtml,
  todayTop3Html,
  sellableStockHtml,
  ledgerHtml,
  marketRowHtml,
  money,
  nameOf,
  navHtml,
  policyHtml,
  productById,
  qtyText,
  recordOptionHtml,
  reportHtml,
  reportMetricsHtml,
  shortDate,
  shortTime,
  signedMoney,
  sideAlertHtml,
  soHtml,
  spiritHistoryHtml,
  statusOf,
  stockCardHtml,
  stockOf,
  stocktakeHtml,
  summaryBar,
  t,
  tableRowHtml,
  type StockStatus,
  type ViewModel
} from './ui/render';

type View = 'stock' | 'alert' | 'market' | 'sales' | 'report' | 'customer' | 'gift' | 'ledgers' | 'stocktake' | 'approval' | 'restock' | 'clearance';
type RecType = 'in' | 'out' | 'move' | 'check' | 'return' | 'exchange' | 'damage' | 'supplier-return' | 'internal' | 'transit-in' | 'transit-arrive';
type Filter = 'all' | StockStatus;

const DAY = 86_400_000;
const WAREHOUSES: SellableWarehouse[] = ['store', 'warehouse', 'consignment'];

function el<T extends HTMLElement>(selector: string): T {
  const node = document.querySelector(selector);
  if (!node) throw new Error(`Missing element: ${selector}`);
  return node as T;
}

function input(selector: string): HTMLInputElement {
  return el<HTMLInputElement>(selector);
}

function select(selector: string): HTMLSelectElement {
  return el<HTMLSelectElement>(selector);
}

function intOf(node: HTMLInputElement): number {
  const value = Number(node.value);
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/** 严格整数：空值按 0，非整数或超出业务上限返回 null，不做静默取整 */
const MAX_QUANTITY = 1_000_000;

function strictIntOf(node: HTMLInputElement): number | null {
  const value = node.value.trim();
  if (value === '') return 0;
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed > MAX_QUANTITY) return null;
  return parsed;
}

function errorKey(code: string): string {
  const map: Record<string, string> = {
    INVALID_QUANTITY: 'errorInvalidQuantity',
    INVALID_PRICE: 'errorInvalidPrice',
    INVALID_WAREHOUSE: 'errorInvalidWarehouse',
    WAREHOUSE_NOT_SELLABLE: 'errorWarehouseNotSellable',
    INSUFFICIENT_STOCK: 'errorInsufficient',
    NO_DIFFERENCE: 'errorNoDifference',
    ENTRY_NOT_FOUND: 'errorEntryNotFound',
    CANNOT_REVERSE: 'errorCannotReverse',
    ALREADY_REVERSED: 'errorAlreadyReversed'
  };
  return map[code] ?? '';
}

let corrupted = false;
let corruptBackupKey = '';
/** 恢复真实数据后不再需要用常驻警示条提醒“当前是演示数据” */
function hideCorruptBar(): void {
  const bar = document.querySelector<HTMLElement>('#corruptBar');
  if (bar) bar.style.display = 'none';
}
function createStore(): Store {
  const storage = browserStorage();
  try {
    return new Store(storage, { now: () => Date.now() });
  } catch {
    corrupted = true;
    try {
      const raw = storage?.getItem(STORAGE_KEY);
      if (storage && raw) {
        corruptBackupKey = `chuncang.corrupt.${Date.now()}`;
        storage.setItem(corruptBackupKey, raw);
        storage.removeItem(STORAGE_KEY);
      }
    } catch {
      // 即使备份失败也不删除原始内容
    }
    return new Store(storage, { now: () => Date.now() });
  }
}

const store = createStore();

/** 写入失败必须让用户看见，不能静默丢数据 */
store.onStorageError = (message) => {
  const bar = document.querySelector<HTMLElement>('#storageBar');
  if (!bar) return;
  bar.style.display = 'flex';
  bar.title = message;
};

const ui = {
  view: 'stock' as View,
  filter: 'all' as Filter,
  cat: 'all' as Category | 'all',
  q: '',
  brand: 'all' as string,
  wh: 'all' as string,
  page: 1 as number,
  sort: 'qty' as 'cat' | 'brand' | 'name' | 'wh' | 'qty' | 'cost' | 'ref' | 'pnl' | 'status',
  sortDir: -1,
  mode: 'table' as 'table' | 'aggregate' | 'cards',
  nav: 'all',
  alertState: 'todo' as 'todo' | 'done',
  alertLimit: 50,
  ledgerLimit: 50,
  soState: 'all' as 'all' | 'pending' | 'shipped' | 'reversed',
  soDate: 'all' as 'all' | 'today' | 'yesterday' | 'daybefore' | 'week' | 'month' | 'custom',
  soFrom: 0 as number,
  soTo: 0 as number,
  repGranularity: 'day' as 'day' | 'month' | 'year',
  selected: null as string | null,
  compare: [] as string[],
  chartRange: typeof window !== 'undefined' && window.matchMedia('(min-width:1200px)').matches ? 360 : 30,
  chartTable: false,
  recordType: 'in' as RecType,
  priceContext: '',
  p1Shown: false,
  lastUndo: null as string | null,
  sphSpiritId: '' as string,
  sphFrom: 0 as number,
  sphTo: 0 as number,
  sphKind: '' as string,
  priceSpiritId: '' as string,
  clearanceItemId: '' as string,
  /** 导出库存表：全部 / 仅当前筛选 */
  exportScope: 'all' as 'all' | 'filtered',
  /** 导出库存表：余额为 0 的酒品是否保留 */
  exportZero: 'hide' as 'hide' | 'show'
};

/** 酒品选择器回调；null 表示选择器未打开 */
let pickerState: {
  onPick: (id: string) => void;
  extraTop?: { id: string; label: string };
  /** 非酒品列表（如客户）时使用；不传则列出全部酒品 */
  items?: Array<{ id: string; label: string; sub?: string }>;
} | null = null;

let cachedSeries: Record<string, number[]> | null = null;
function series(): Record<string, number[]> {
  cachedSeries ??= marketSeries(store.snapshot.products);
  return cachedSeries;
}

function vm(): ViewModel {
  const snapshot = store.snapshot;
  return {
    lang: snapshot.settings.lang,
    products: snapshot.products,
    inventory: store.inventory(),
    entries: snapshot.entries,
    alerts: store.alerts(),
    acknowledged: snapshot.acknowledged,
    demandBottles: snapshot.demandBottles,
    watch: snapshot.settings.watch,
    series: series(),
    compare: ui.compare,
    customers: snapshot.customers,
    salesOrders: snapshot.salesOrders,
    giftCards: snapshot.giftCards,
    stocktakeTasks: snapshot.stocktakeTasks,
    stocktakeLines: snapshot.stocktakeLines,
    alertHandles: snapshot.alertHandles,
    alertConfigs: snapshot.alertConfigs
  };
}

/** 仍可下单的客户（停用客户保留历史，但不出现在新单据下拉里） */
function activeCustomers(model: ViewModel): Customer[] {
  return model.customers.filter(customer => !customer.archived);
}

function filtered(model: ViewModel): Product[] {
  const query = ui.q.trim().toLowerCase();
  return model.products.filter(product => {
    if (ui.cat !== 'all' && product.category !== ui.cat) return false;
    if (ui.brand !== 'all' && product.brandZh !== ui.brand) return false;
    if (ui.filter !== 'all' && statusOf(model, product) !== ui.filter) return false;
    if (ui.nav === 'todo' && statusOf(model, product) === 'ok') return false;
    if (ui.wh === 'store' || ui.wh === 'warehouse' || ui.wh === 'consignment') {
      if (stockOf(model, product.id).byWarehouse[ui.wh] <= 0) return false;
    }
    if (query) {
      const haystack = [product.nameZh, product.nameEn, product.brandZh, product.brandEn, product.spec, product.id]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

function renderCatChips(model: ViewModel): void {
  const counts: Record<string, number> = { all: model.products.length, baijiu: 0, wine: 0, whisky: 0, beer: 0 };
  for (const p of model.products) counts[p.category] = (counts[p.category] ?? 0) + 1;
  const zh = model.lang === 'zh';
  const items: Array<[string, string]> = [
    ['all', `${zh ? '全部' : 'All'} (${counts.all})`],
    ['baijiu', `${t(model, 'catBaijiu')} (${counts.baijiu})`],
    ['wine', `${t(model, 'catWine')} (${counts.wine})`],
    ['whisky', `${t(model, 'catWhisky')} (${counts.whisky})`],
    ['beer', `${t(model, 'catBeer')} (${counts.beer})`]
  ];
  el('#catChips').innerHTML = items
    .map(([k, label]) => `<button class="chip ${ui.cat === k ? 'on' : ''}" data-cat="${k}">${label}</button>`)
    .join('');
}

function renderBrandChips(model: ViewModel): void {
  const brands = new Map<string, number>();
  for (const p of model.products) {
    const key = p.brandZh ?? p.brandEn ?? '其他';
    brands.set(key, (brands.get(key) ?? 0) + 1);
  }
  const sorted = [...brands.entries()].sort((a, b) => b[1] - a[1]);
  const top = sorted.slice(0, 12);  // 动态 top 12 品牌
  el('#brandChips').innerHTML =
    `<button class="chip ${ui.brand === 'all' ? 'on' : ''}" data-brand="all">${model.lang === 'zh' ? '全部品牌' : 'All brands'}</button>` +
    top.map(([b, n]) => `<button class="chip ${ui.brand === b ? 'on' : ''}" data-brand="${b}">${b} (${n})</button>`).join('');
}

function renderWhChips(model: ViewModel): void {
  const counts = { all: 0, store: 0, warehouse: 0, consignment: 0 };
  for (const p of model.products) {
    const s = stockOf(model, p.id);
    counts.all++;
    if (s.byWarehouse.store > 0) counts.store++;
    if (s.byWarehouse.warehouse > 0) counts.warehouse++;
    if (s.byWarehouse.consignment > 0) counts.consignment++;
  }
  const zh = model.lang === 'zh';
  el('#whChips').innerHTML = [
    ['all', `${zh ? '全部' : 'All'} (${counts.all})`],
    ['store', `${zh ? '门店' : 'Store'} (${counts.store})`],
    ['warehouse', `${zh ? '仓库' : 'Warehouse'} (${counts.warehouse})`],
    ['consignment', `${zh ? '寄售' : 'Consignment'} (${counts.consignment})`]
  ].map(([k, label]) => `<button class="chip ${ui.wh === k ? 'on' : ''}" data-wh="${k}">${label}</button>`).join('');
}

function renderAggregate(model: ViewModel): void {
  const list = filtered(model);
  const byCat = new Map<string, { count: number; bottles: number; cost: number; brands: Map<string, { count: number; bottles: number; cost: number }> }>();
  for (const p of list) {
    const st = stockOf(model, p.id);
    const cat = p.category;
    const brand = p.brandZh ?? p.brandEn ?? '其他';
    if (!byCat.has(cat)) byCat.set(cat, { count: 0, bottles: 0, cost: 0, brands: new Map() });
    const g = byCat.get(cat)!;
    g.count++;
    g.bottles += st.totalBottles;
    g.cost += st.remainingCostFen;
    if (!g.brands.has(brand)) g.brands.set(brand, { count: 0, bottles: 0, cost: 0 });
    const b = g.brands.get(brand)!;
    b.count++;
    b.bottles += st.totalBottles;
    b.cost += st.remainingCostFen;
  }
  const catLabels: Record<string, string> = {
    baijiu: `🥃 ${t(model, 'catBaijiu')}`,
    wine: `🍷 ${t(model, 'catWine')}`,
    whisky: `🥃 ${t(model, 'catWhisky')}`,
    beer: `🍺 ${t(model, 'catBeer')}`
  };
  const zh = model.lang === 'zh';
  let html = '';
  const grandTotalBottles = [...byCat.values()].reduce((s, c) => s + c.bottles, 0);
  const grandTotalCost = [...byCat.values()].reduce((s, c) => s + c.cost, 0);
  const moneyText = (fen: number) => `¥${(fen / 100).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
  html += `<div class="agg-grand">${zh ? '合计' : 'Total'} ${list.length} ${zh ? '款' : 'items'} · ${zh ? '总库存' : 'Stock'} ${grandTotalBottles.toLocaleString()} · ${zh ? '总金额' : 'Value'} ${moneyText(grandTotalCost)}</div>`;
  for (const [cat, g] of [...byCat.entries()].sort((a, b) => b[1].cost - a[1].cost)) {
    html += `<div class="agg-cat"><div class="agg-cat-head"><b>${catLabels[cat] ?? cat}</b> <span class="agg-sub">${g.count} ${zh ? '款' : 'items'} · ${zh ? '库存' : 'Stock'} ${g.bottles.toLocaleString()} · ${moneyText(g.cost)}</span></div>`;
    const sorted = [...g.brands.entries()].sort((a, b) => b[1].cost - a[1].cost);
    for (const [brand, b] of sorted) {
      html += `<div class="agg-brand"><span>${brand}</span> <span>${b.count} ${zh ? '款' : 'items'}</span> <span>${b.bottles.toLocaleString()} ${t(model, 'bottle')}</span> <span>${moneyText(b.cost)}</span></div>`;
    }
    html += '</div>';
  }
  el('#aggregateBlock').innerHTML = html;
}

/* ---------- 渲染 ---------- */
function applyI18n(model: ViewModel): void {
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach(node => {
    const key = node.dataset.i18n;
    if (key) node.textContent = t(model, key);
  });
  document.querySelectorAll<HTMLInputElement>('[data-i18n-ph]').forEach(node => {
    const key = node.dataset.i18nPh;
    if (key) node.placeholder = t(model, key);
  });
  document.documentElement.lang = model.lang === 'zh' ? 'zh-CN' : 'en';
  document.title = t(model, 'appTitle');
  document.querySelectorAll<HTMLElement>('.lang button').forEach(button => {
    button.classList.toggle('on', button.dataset.lang === model.lang);
  });
}

function renderSummary(model: ViewModel): void {
  const bar = el('#summaryBar');
  const badge = el('#tabBadge');
  const { count, level, p0 } = summaryBar(model);
  bar.classList.toggle('p0', p0);
  el('#summaryText').innerHTML = count
    ? t(model, 'summary', { n: count, l: level })
    : t(model, 'summaryNone');
  el('#summaryGo').textContent = t(model, 'goHandle');
  el('#sideAlertCount').textContent = String(count);
  badge.textContent = String(count);
  badge.hidden = count === 0;
}

const PAGE_SIZE = 50;

function renderStock(model: ViewModel): void {
  if (ui.mode !== 'cards') return;
  const rank: Record<StockStatus, number> = { low: 0, slow: 1, over: 2, ok: 3 };
  const list = filtered(model)
    .slice()
    .sort(
      (a, b) =>
        rank[statusOf(model, a)] - rank[statusOf(model, b)] ||
        stockOf(model, b.id).remainingCostFen - stockOf(model, a.id).remainingCostFen
    )
    .slice(0, 100);  // 卡片模式只渲染 top 100（避免 DOM 爆炸）
  el('#stockList').innerHTML = list.length
    ? list.map(product => stockCardHtml(model, product)).join('')
    : `<div class="empty"><b>${t(model, 'emptyStock')}</b></div>`;
}

function renderFilters(model: ViewModel): void {
  const counts: Record<Filter, number> = { all: model.products.length, low: 0, over: 0, slow: 0, ok: 0 };
  for (const product of model.products) counts[statusOf(model, product)] += 1;
  const items: Array<[Filter, string]> = [
    ['all', t(model, 'all')],
    ['low', t(model, 'low')],
    ['over', t(model, 'over')],
    ['slow', t(model, 'slow')]
  ];
  // 渲染到 stockFilters（已被移到 chip 之外，保留状态 chip）
  const sf = document.querySelector<HTMLElement>('#stockFilters');
  if (sf) sf.innerHTML = items
    .map(([key, label]) => `<button class="chip ${ui.filter === key ? 'on' : ''}" data-filter="${key}">${label}<span class="c">${counts[key]}</span></button>`)
    .join('');
}

function sortedFiltered(model: ViewModel): Product[] {
  const dir = ui.sortDir;
  const list = filtered(model).slice();
  list.sort((a, b) => {
    if (ui.sort === 'cat') return a.category.localeCompare(b.category) * dir;
    if (ui.sort === 'brand') return (a.brandZh ?? '').localeCompare(b.brandZh ?? '') * dir;
    if (ui.sort === 'name') return nameOf(a, model.lang).localeCompare(nameOf(b, model.lang)) * dir;
    let left = 0, right = 0;
    if (ui.sort === 'qty') { left = stockOf(model, a.id).totalBottles; right = stockOf(model, b.id).totalBottles; }
    else if (ui.sort === 'cost') { left = stockOf(model, a.id).averageCostFen; right = stockOf(model, b.id).averageCostFen; }
    else if (ui.sort === 'ref') { left = a.referencePriceFen; right = b.referencePriceFen; }
    else if (ui.sort === 'pnl') {
      left = (a.referencePriceFen - stockOf(model, a.id).averageCostFen) * stockOf(model, a.id).totalBottles;
      right = (b.referencePriceFen - stockOf(model, b.id).averageCostFen) * stockOf(model, b.id).totalBottles;
    } else if (ui.sort === 'status') {
      // 按“需要多紧急处理”排序：缺货/低库存 → 超储 → 滞销 → 正常
      const rank: Record<StockStatus, number> = { low: 3, over: 2, slow: 1, ok: 0 };
      left = rank[statusOf(model, a)];
      right = rank[statusOf(model, b)];
    } else if (ui.sort === 'wh') {
      // 仓位：先按门店库存，再按仓库库存，确实与“数量”不同
      const sa = stockOf(model, a.id).byWarehouse;
      const sb = stockOf(model, b.id).byWarehouse;
      left = sa.store * 1000 + sa.warehouse;
      right = sb.store * 1000 + sb.warehouse;
    } else { left = stockOf(model, a.id).totalBottles; right = stockOf(model, b.id).totalBottles; }
    return (left - right) * dir;
  });
  return list;
}

function renderTable(model: ViewModel): void {
  const list = sortedFiltered(model);

  // 分页
  const total = list.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (ui.page > totalPages) ui.page = totalPages;
  const start = (ui.page - 1) * PAGE_SIZE;
  const pageSlice = list.slice(start, start + PAGE_SIZE);
  el('#tableBody').innerHTML = pageSlice.length > 0
    ? pageSlice.map(product => tableRowHtml(model, product, ui.selected === product.id)).join('')
    : `<tr><td colspan="99"><div class="empty"><b>${t(model, ui.q.trim() ? 'searchEmpty' : 'emptyStock')}</b></div></td></tr>`;
  el('#tableCount').textContent = `${total} ${model.lang === 'zh' ? '条' : 'items'} · 第 ${ui.page}/${totalPages} 页`;
  el('#cmpCount').textContent = String(ui.compare.length);
  // 分页控件
  const pag = el('#pagination');
  if (totalPages <= 1) {
    pag.innerHTML = '';
  } else {
    let pager = '';
    pager += `<button class="pg-btn" data-pg="${ui.page - 1}" ${ui.page === 1 ? 'disabled' : ''}>‹</button>`;
    const maxBtn = 7;
    let s = Math.max(1, ui.page - Math.floor(maxBtn / 2));
    let e = Math.min(totalPages, s + maxBtn - 1);
    if (e - s + 1 < maxBtn) s = Math.max(1, e - maxBtn + 1);
    if (s > 1) pager += `<button class="pg-btn" data-pg="1">1</button>`;
    if (s > 2) pager += `<span class="pg-ell">…</span>`;
    for (let i = s; i <= e; i++) pager += `<button class="pg-btn ${i === ui.page ? 'on' : ''}" data-pg="${i}">${i}</button>`;
    if (e < totalPages - 1) pager += `<span class="pg-ell">…</span>`;
    if (e < totalPages) pager += `<button class="pg-btn" data-pg="${totalPages}">${totalPages}</button>`;
    pager += `<button class="pg-btn" data-pg="${ui.page + 1}" ${ui.page === totalPages ? 'disabled' : ''}>›</button>`;
    pag.innerHTML = pager;
  }
}

function renderAlerts(model: ViewModel): void {
  // todo → open；done → handled + ignored
  const list = model.alerts.filter(a =>
    ui.alertState === 'todo' ? a.status === 'open' : a.status !== 'open'
  );
  const shown = list.slice(0, ui.alertLimit);
  const groups = (['P0', 'P1', 'P2'] as const)
    .map(level => {
      const items = shown.filter(alert => alert.level === level);
      if (!items.length) return '';
      return `<div class="alert-group">
        <div class="group-t">${level} · ${items.length}</div>
        ${items.map(alert => alertListRowHtml(model, alert)).join('')}
      </div>`;
    })
    .join('');
  const more = list.length > shown.length
    ? `<div style="text-align:center;padding:12px"><button class="btn-ghost sm" id="alertMoreBtn">${model.lang === 'zh' ? `加载更多（已显示 ${shown.length}/${list.length}）` : `Load more (${shown.length}/${list.length})`}</button></div>`
    : '';
  el('#alertBody').innerHTML = (groups || `<div class="empty"><b>${t(model, 'emptyAlert')}</b></div>`) + more;
  el('#alertSub').textContent = t(model, 'alertSub');
}

function renderAlertRules(model: ViewModel): void {
  const container = el('#rulesBody');
  if (!container) return;
  container.innerHTML = alertRulesHtml(model);
}

function renderMarket(model: ViewModel): void {
  const query = ui.q.trim().toLowerCase();
  const list = model.products
    .filter(product => {
      if (ui.cat !== 'all' && product.category !== ui.cat) return false;
      if (!query) return true;
      const haystack = [product.nameZh, product.nameEn, product.brandZh, product.brandEn].join(' ').toLowerCase();
      return haystack.includes(query);
    })
    .sort((a, b) => b.referencePriceFen - a.referencePriceFen);
  const chips: Array<[Category | 'all', string]> = [
    ['all', t(model, 'catAll')],
    ['baijiu', t(model, 'catBaijiu')],
    ['wine', t(model, 'catWine')],
    ['whisky', t(model, 'catWhisky')],
    ['beer', t(model, 'catBeer')]
  ];
  el('#mktFilters').innerHTML = chips
    .map(([key, label]) => `<button class="chip ${ui.cat === key ? 'on' : ''}" data-cat="${key}">${label}</button>`)
    .join('');
  el('#mktList').innerHTML = list.length
    ? list.map(product => marketRowHtml(model, product)).join('')
    : `<div class="empty"><b>${t(model, 'searchEmpty')}</b></div>`;
}

function renderSide(model: ViewModel): void {
  const open = activeAlerts(model).slice(0, 4);
  el('#sideAlerts').innerHTML = open.length
    ? open.map(alert => sideAlertHtml(model, alert)).join('')
    : `<div style="font-size:11px;color:var(--dim);padding:6px">${t(model, 'emptyAlert')}</div>`;
  el('#policyList').innerHTML = policyHtml(model);
  el('#sideNav').innerHTML = navHtml(model, ui.nav);
  el('#sideFav').innerHTML = model.watch.length
    ? favHtml(model)
    : `<div style="font-size:11px;color:var(--dim);padding:6px">${t(model, 'emptyFav')}</div>`;
}

function renderPanel(): void {
  let model = vm();
  if (!ui.selected) {
    const first = filtered(model)[0] ?? model.products[0];
    ui.selected = first ? first.id : null;
  }
  const product = ui.selected ? productById(model, ui.selected) : undefined;
  if (!product) return;
  el('#panelBody').innerHTML = detailHtml(model, product, false, ui.chartRange, ui.chartTable);
  bindDetail(el('#panelBody'), product, false);
}

function applyMode(): void {
  const wide = window.matchMedia('(min-width:1200px)').matches;
  const tableWrap = el('#tableWrap');
  const list = el('#stockList');
  const agg = el('#aggregateBlock');
  if (ui.mode === 'aggregate') {
    tableWrap.hidden = true;
    list.hidden = true;
    agg.hidden = false;
  } else {
    tableWrap.hidden = false;
    list.hidden = false;
    agg.hidden = true;
  }
  if (wide && ui.mode === 'cards') {
    tableWrap.classList.add('cards-mode');
    list.style.display = 'grid';
    list.style.gridTemplateColumns = 'repeat(3,1fr)';
    list.style.padding = '12px 24px 40px';
    list.style.gap = '12px';
  } else {
    tableWrap.classList.remove('cards-mode');
    list.removeAttribute('style');
  }
  document.querySelectorAll<HTMLElement>('#viewMode button').forEach(button => {
    button.classList.toggle('on', button.dataset.mode === ui.mode);
  });
}

function renderAll(): void {
  const model = vm();
  applyI18n(model);
  fillRecord(model);
  renderSummary(model);
  el('#kpis').innerHTML = kpiHtml(model);
  el('#sellableStock').innerHTML = sellableStockHtml(model);
  el('#todayTop3').innerHTML = todayTop3Html(model);
  renderCatChips(model);
  renderBrandChips(model);
  renderWhChips(model);
  renderFilters(model);  // 状态 chip（low/over/slow）
  renderStock(model);
  renderTable(model);
  renderAggregate(model);
  renderAlerts(model);
  renderAlertRules(model);
  renderAlertRecords();
  renderApprovals(model);
  renderRestock(model);
  renderClearance(model);
  renderMarket(model);
  renderSales(model);
  renderReport(model);
  renderCustomers(model);
  renderGifts(model);
  renderLedgers(model);
  renderStocktake(model);
  renderSide(model);
  renderPanel();
  applyMode();
  syncRecord(false);
  applyA11y();
}

/** 给没有 label 的控件补 aria-label，并给纯图标按钮补无障碍名称 */
function applyA11y(): void {
  document.querySelectorAll<HTMLElement>('input,select,textarea').forEach(node => {
    if (node.getAttribute('aria-label') || node.getAttribute('aria-labelledby')) return;
    const id = node.id;
    const explicit = id ? document.querySelector(`label[for="${id}"]`) : null;
    const candidates = [
      explicit?.textContent?.trim(),
      node.getAttribute('placeholder') ?? undefined,
      node.closest('.fld,.field,.f-row')?.querySelector('label,span,b')?.textContent?.trim(),
      node.getAttribute('title') ?? undefined
    ];
    const text = candidates.find(value => !!value);
    if (text) node.setAttribute('aria-label', text);
  });
  document.querySelectorAll<HTMLElement>('.icon-btn,.m-close,.sheet-h .x').forEach(node => {
    if (node.getAttribute('aria-label')) return;
    const text = node.getAttribute('title') ?? node.textContent?.trim();
    if (text) node.setAttribute('aria-label', text);
  });
}

function renderSales(model: ViewModel): void {
  const now = new Date();
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  const day0 = d.getTime();
  const day1 = day0 - DAY;
  const day2 = day0 - 2 * DAY;
  const weekStart = day0 - ((now.getDay() + 6) % 7) * DAY; // 周一
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  let fromMs: number | undefined;
  let toMs: number | undefined;
  switch (ui.soDate) {
    case 'today': fromMs = day0; toMs = day0 + DAY; break;
    case 'yesterday': fromMs = day1; toMs = day0; break;
    case 'daybefore': fromMs = day2; toMs = day1; break;
    case 'week': fromMs = weekStart; toMs = day0 + DAY; break;
    case 'month': fromMs = monthStart; toMs = day0 + DAY; break;
    case 'custom': fromMs = ui.soFrom || undefined; toMs = ui.soTo ? ui.soTo + DAY - 1 : undefined; break;
  }
  el('#soList').innerHTML = soHtml(model, ui.soState, fromMs, toMs);
  document.querySelectorAll<HTMLElement>('#soSeg button').forEach(btn => {
    btn.classList.toggle('on', btn.dataset.sostate === ui.soState);
  });
  document.querySelectorAll<HTMLElement>('#soDateBar button[data-so-date]').forEach(btn => {
    btn.classList.toggle('on', btn.dataset.soDate === ui.soDate);
  });
  document.querySelectorAll<HTMLElement>('#soList [data-so-act]').forEach(btn => {
    btn.onclick = () => handleSoAction(btn.dataset.soAct!, btn.dataset.so!);
  });
}

function renderReport(model: ViewModel): void {
  const now = Date.now();
  let rows: import('./domain/report-projector').ReportRow[] = [];
  const { from, to } =
    ui.repGranularity === 'day' ? { from: startOfDay(now), to: endOfDay(now) }
    : ui.repGranularity === 'month' ? { from: startOfMonth(now), to: endOfMonth(now) }
    : { from: startOfYear(now), to: endOfYear(now) };
  rows = projectReport(model.entries, ui.repGranularity, now, { from, to });
  // fallback：日期范围筛选后为空 → 拉全部流水（避免用户看到空白）
  if (rows.length === 0) {
    rows = projectReport(model.entries, ui.repGranularity, now);
  }
  el('#reportBody').innerHTML = reportHtml(model, rows);
  el('#reportMetrics').innerHTML = reportMetricsHtml(model);
  document.querySelectorAll<HTMLElement>('#repSeg button').forEach(btn => {
    btn.classList.toggle('on', btn.dataset.rep === ui.repGranularity);
  });
}

function renderCustomers(model: ViewModel): void {
  el('#customerList').innerHTML = customerHtml(model);
  document.querySelectorAll<HTMLElement>('#customerList [data-cu-act]').forEach(btn => {
    btn.onclick = () => handleCuAction(btn.dataset.cuAct!, btn.dataset.cu!);
  });
}

function renderGifts(model: ViewModel): void {
  el('#giftList').innerHTML = giftHtml(model);
}

function renderLedgers(model: ViewModel): void {
  el('#ledgerBody').innerHTML = ledgerHtml(model, ui.ledgerLimit);
  document.querySelectorAll<HTMLElement>('#ledgerBody .ledger-rev').forEach(btn => {
    btn.onclick = () => handleReverse(btn.dataset.entry!);
  });
  const more = document.querySelector<HTMLElement>('#ledgerMoreBtn');
  if (more) {
    more.onclick = () => {
      ui.ledgerLimit += 50;
      renderLedgers(model);
    };
  }
}

function renderStocktake(model: ViewModel): void {
  el('#stocktakeBody').innerHTML = stocktakeHtml(model);
  // 编辑实盘数量
  document.querySelectorAll<HTMLInputElement>('#stocktakeBody .st-physical').forEach(inp => {
    inp.addEventListener('change', () => {
      const raw = inp.value.trim();
      if (!/^\d+$/.test(raw)) {
        showToast(model.lang === 'zh' ? '实盘数量必须是大于等于 0 的整数' : 'Physical count must be a non-negative integer');
        renderStocktake(model);
        return;
      }
      try {
        store.updateStocktakeLine(inp.dataset.line!, Number(raw));
      } catch {
        showToast(model.lang === 'zh' ? '实盘数量必须是大于等于 0 的整数' : 'Physical count must be a non-negative integer');
        renderStocktake(model);
      }
    });
  });
  // 备注只更新备注，不影响实盘数量和差异
  document.querySelectorAll<HTMLInputElement>('#stocktakeBody .st-note').forEach(inp => {
    inp.addEventListener('change', () => {
      store.updateStocktakeNote(inp.dataset.line!, inp.value);
    });
  });
  // 提交盘点
  document.querySelectorAll<HTMLElement>('#stocktakeBody [data-st-submit]').forEach(btn => {
    btn.onclick = () => {
      const taskId = btn.dataset.stSubmit!;
      if (currentRole !== 'boss') {
        submitStocktakeApprovals(taskId);
        return;
      }
      // 有差异时先二次确认：直接提交会立刻改库存并生成流水
      const lines = store.snapshot.stocktakeLines.filter(line => line.taskId === taskId);
      const diffs = lines.filter(line => line.diff !== 0);
      if (diffs.length > 0) {
        const net = diffs.reduce((sum, line) => sum + line.diff, 0);
        const ok = confirm(model.lang === 'zh'
          ? `本次盘点有 ${diffs.length} 款存在差异，净差异 ${net >= 0 ? '+' : ''}${net} 瓶。\n提交后会立即调整库存并生成差异流水，确认提交？`
          : `${diffs.length} product(s) differ, net ${net >= 0 ? '+' : ''}${net} bottles. Stock will be adjusted immediately. Submit?`);
        if (!ok) return;
      }
      try {
        const entries = store.submitStocktakeTask(taskId);
        const delta = entries.reduce((sum, entry) => sum + entry.bottlesDelta, 0);
        addLog(
          '提交盘点',
          `盘点单 ${taskId}`,
          undefined,
          model.lang === 'zh'
            ? `${entries.length} 条差异 · 净差异 ${delta >= 0 ? '+' : ''}${delta} 瓶`
            : `${entries.length} variances, net ${delta >= 0 ? '+' : ''}${delta} bottles`
        );
        showToast(`已提交盘点，生成 ${entries.length} 条差异流水`);
      } catch (err) {
        showToast(stocktakeErrorText(model, err));
      }
    };
  });
}

function stocktakeErrorText(model: ViewModel, error: unknown): string {
  const code = error instanceof Error ? error.message : '';
  const map: Record<string, [string, string]> = {
    INVALID_PHYSICAL: ['实盘数量必须是大于等于 0 的整数', 'Physical count must be a non-negative integer'],
    STOCK_WOULD_GO_NEGATIVE: ['调整后库存不能为负数，请检查实盘数量', 'Stock cannot become negative after adjustment'],
    TASK_NOT_FOUND: ['盘点单不存在', 'Stocktake task not found'],
    TASK_NOT_DRAFT: ['盘点单已提交，不能重复提交', 'Stocktake task already submitted']
  };
  const entry = map[code];
  return entry ? (model.lang === 'zh' ? entry[0] : entry[1]) : String(error);
}

/** 非老板盘点：逐条差异生成待审批申请，老板批准后才写入库存 */
function submitStocktakeApprovals(taskId: string): void {
  const model = vm();
  const task = store.snapshot.stocktakeTasks.find(item => item.id === taskId);
  if (!task) {
    showToast(model.lang === 'zh' ? '盘点单不存在' : 'Stocktake task not found');
    return;
  }
  if (task.status !== 'draft') {
    showToast(model.lang === 'zh' ? '盘点单已提交，不能重复提交' : 'Stocktake task already submitted');
    return;
  }
  const lines = store.snapshot.stocktakeLines.filter(line => line.taskId === taskId && line.diff !== 0);
  if (lines.length === 0) {
    showToast(model.lang === 'zh' ? '没有差异，无需提交' : 'No differences to submit');
    return;
  }
  const inventory = store.inventory();
  for (const line of lines) {
    if (!Number.isInteger(line.physicalBottles) || line.physicalBottles < 0) {
      showToast(model.lang === 'zh' ? '实盘数量必须是大于等于 0 的整数' : 'Physical count must be a non-negative integer');
      renderStocktake(model);
      return;
    }
    const current = inventory.spirits[line.spiritId]?.byWarehouse[task.warehouse] ?? 0;
    if (current + line.diff < 0) {
      const product = productById(model, line.spiritId);
      const name = product ? nameOf(product, model.lang) : line.spiritId;
      showToast(model.lang === 'zh'
        ? `${name} 调整后库存将为负数（当前 ${current} 瓶），请检查实盘数量`
        : `${name} would have negative stock (current ${current}); check the count`);
      return;
    }
  }
  for (const line of lines) {
    store.submitApproval({
      kind: 'check',
      spiritId: line.spiritId,
      warehouse: task.warehouse,
      cases: 0,
      bottles: line.physicalBottles,
      quantity: line.physicalBottles,
      priceFen: 0,
      note: [`盘点单 ${task.id} · 实盘 ${line.physicalBottles} 瓶`, line.note].filter(Boolean).join(' · '),
      applicantRole: currentRole as UserRole
    });
  }
  store.markStocktakePendingApproval(taskId);
  addLog('提交盘点审批', `${task.id}`, undefined, `${lines.length} 条差异 · 待老板审批`);
  showToast(model.lang === 'zh'
    ? `已提交 ${lines.length} 条盘点差异申请，老板批准后写入库存`
    : `${lines.length} stocktake requests submitted for owner approval`);
}

function renderAlertRecords(): void {
  const model = vm();
  const snapshot = store.snapshot;
  const blocks: string[] = [];
  const pendingRestock = snapshot.restockOrders.filter(order => order.status === 'pending').length;
  const pendingClearance = snapshot.clearanceItems.filter(item => item.status === 'pending').length;
  if (snapshot.restockOrders.length > 0) {
    blocks.push(`<h3>${model.lang === 'zh' ? '补货单' : 'Restock orders'}（${snapshot.restockOrders.length}）· ${model.lang === 'zh' ? '待处理' : 'pending'} ${pendingRestock}
      <button class="btn-ghost sm" data-goto="restock">${model.lang === 'zh' ? '查看补货单 ›' : 'View orders ›'}</button></h3>`);
  }
  if (snapshot.clearanceItems.length > 0) {
    blocks.push(`<h3>${model.lang === 'zh' ? '清货清单' : 'Clearance list'}（${snapshot.clearanceItems.length}）· ${model.lang === 'zh' ? '待处理' : 'pending'} ${pendingClearance}
      <button class="btn-ghost sm" data-goto="clearance">${model.lang === 'zh' ? '查看清货清单 ›' : 'View clearance ›'}</button></h3>`);
  }
  el('#alertRecords').innerHTML = blocks.length
    ? `<div class="alert-records">${blocks.join('')}</div>`
    : '';
}

/* ---------- 审批中心 ---------- */
function approvalKindLabel(model: ViewModel, kind: ApprovalRequest['kind']): string {
  if (model.lang !== 'zh') {
    return kind === 'check' ? 'Stocktake adjustment' : kind === 'damage' ? 'Damage write-off' : 'Supplier return';
  }
  return kind === 'check' ? '盘点调整' : kind === 'damage' ? '破损出库' : '供应商退货';
}

function roleText(model: ViewModel, role: UserRole): string {
  if (model.lang === 'zh') {
    return role === 'boss' ? '老板' : role === 'sales' ? '销售' : role === 'warehouse' ? '仓管' : '财务';
  }
  return role === 'boss' ? 'Owner' : role === 'sales' ? 'Sales' : role === 'warehouse' ? 'Warehouse' : 'Finance';
}

function approvalCardHtml(model: ViewModel, request: ApprovalRequest, isBoss: boolean): string {
  const product = productById(model, request.spiritId);
  const name = product ? nameOf(product, model.lang) : request.spiritId;
  const statusLabel = request.status === 'pending'
    ? (model.lang === 'zh' ? '待审批' : 'Pending')
    : request.status === 'approved'
    ? (model.lang === 'zh' ? '已批准' : 'Approved')
    : (model.lang === 'zh' ? '已拒绝' : 'Rejected');
  const actions = isBoss && request.status === 'pending'
    ? `<button class="btn-primary sm" data-ap-act="approve" data-ap="${request.id}">${model.lang === 'zh' ? '批准' : 'Approve'}</button>
       <button class="btn-danger sm" data-ap-act="reject" data-ap="${request.id}">${model.lang === 'zh' ? '拒绝' : 'Reject'}</button>`
    : '';
  const result = request.status === 'pending'
    ? ''
    : `<div class="doc-result ${request.status}">${statusLabel} · ${roleText(model, request.decidedBy ?? 'boss')} · ${request.decidedAt ? shortDate(model, request.decidedAt) : ''}${request.remark ? ` · ${esc(request.remark)}` : ''}</div>`;
  return `<div class="doc-card" data-ap="${request.id}">
    <div class="doc-head">
      <b>${esc(approvalKindLabel(model, request.kind))}</b>
      <span class="st st-${request.status}">${statusLabel}</span>
      <span class="dim">${shortDate(model, request.createdAt)}</span>
    </div>
    <div class="doc-line"><span>${model.lang === 'zh' ? '酒品' : 'Product'}</span><b>${esc(name)}</b></div>
    <div class="doc-line"><span>${model.lang === 'zh' ? '仓库' : 'Warehouse'}</span><span>${warehouseNameOf(model, request.warehouse)}</span></div>
    <div class="doc-line"><span>${model.lang === 'zh' ? '数量' : 'Quantity'}</span><span>${request.quantity} ${t(model, 'bottle')}</span></div>
    <div class="doc-line"><span>${model.lang === 'zh' ? '申请人' : 'Applicant'}</span><span>${roleText(model, request.applicantRole)}</span></div>
    ${request.note ? `<div class="doc-line"><span>${t(model, 'fNote')}</span><span>${esc(request.note)}</span></div>` : ''}
    ${result}
    ${actions ? `<div class="doc-actions">${actions}</div>` : ''}
  </div>`;
}

function renderApprovals(model: ViewModel): void {
  const isBoss = currentRole === 'boss';
  const all = store.snapshot.approvalRequests.slice().sort((a, b) => b.createdAt - a.createdAt);
  const visible = isBoss ? all : all.filter(request => request.applicantRole === currentRole);
  const pending = visible.filter(request => request.status === 'pending');
  const done = visible.filter(request => request.status !== 'pending');
  const empty = `<div class="empty"><b>${model.lang === 'zh' ? '暂无记录' : 'Nothing here'}</b></div>`;
  el('#approvalList').innerHTML = `
    <div class="doc-section">${isBoss ? (model.lang === 'zh' ? '待审批' : 'Pending') : (model.lang === 'zh' ? '我的待审批申请' : 'My pending requests')}（${pending.length}）</div>
    ${pending.length ? pending.map(request => approvalCardHtml(model, request, isBoss)).join('') : empty}
    <div class="doc-section">${isBoss ? (model.lang === 'zh' ? '已处理' : 'Processed') : (model.lang === 'zh' ? '我的处理结果' : 'My results')}（${done.length}）</div>
    ${done.length ? done.map(request => approvalCardHtml(model, request, isBoss)).join('') : empty}`;
  el('#approvalCount').textContent = model.lang === 'zh' ? `待审批 ${pending.length}` : `${pending.length} pending`;
  const badge = el('#approvalBadge');
  const unseen = visible.filter(request => request.status !== 'pending' && !request.applicantSeen).length;
  const count = isBoss ? pending.length : unseen;
  badge.textContent = String(count);
  badge.hidden = count === 0;
}

/* ---------- 补货单 ---------- */
function renderRestock(model: ViewModel): void {
  const orders = store.snapshot.restockOrders.slice().sort((a, b) => b.createdAt - a.createdAt);
  if (orders.length === 0) {
    el('#restockList').innerHTML = `<div class="empty"><b>${model.lang === 'zh' ? '暂无补货单' : 'No restock orders'}</b>
      <span>${model.lang === 'zh' ? '在预警页点击“生成补货单”后会出现在这里。' : 'Create one from an alert.'}</span></div>`;
    return;
  }
  el('#restockList').innerHTML = orders.map(order => {
    const product = productById(model, order.spiritId);
    const name = product ? nameOf(product, model.lang) : order.spiritId;
    const statusLabel = order.status === 'pending'
      ? (model.lang === 'zh' ? '待补货' : 'Pending')
      : order.status === 'received'
      ? (model.lang === 'zh' ? '已到货' : 'Received')
      : (model.lang === 'zh' ? '已取消' : 'Cancelled');
    const actions = order.status === 'pending'
      ? `<button class="btn-primary sm" data-ro-act="receive" data-ro="${order.id}">${model.lang === 'zh' ? '确认到货' : 'Receive'}</button>
         <button class="btn-ghost sm" data-ro-act="cancel" data-ro="${order.id}">${model.lang === 'zh' ? '取消补货' : 'Cancel'}</button>`
      : '';
    return `<div class="doc-card" data-ro="${order.id}">
      <div class="doc-head"><b>#${esc(order.orderNo)}</b><span class="st st-${order.status}">${statusLabel}</span><span class="dim">${shortDate(model, order.createdAt)}</span></div>
      <div class="doc-line"><span>${model.lang === 'zh' ? '酒品' : 'Product'}</span><b>${esc(name)}</b></div>
      <div class="doc-line"><span>${model.lang === 'zh' ? '仓库' : 'Warehouse'}</span><span>${warehouseNameOf(model, order.warehouse)}</span></div>
      <div class="doc-line"><span>${model.lang === 'zh' ? '数量' : 'Quantity'}</span><span>${order.bottles} ${t(model, 'bottle')}</span></div>
      ${order.receivedAt ? `<div class="doc-line"><span>${model.lang === 'zh' ? '到货时间' : 'Received at'}</span><span>${shortDate(model, order.receivedAt)}</span></div>` : ''}
      ${actions ? `<div class="doc-actions">${actions}</div>` : ''}
    </div>`;
  }).join('');
}

/* ---------- 清货清单 ---------- */
function renderClearance(model: ViewModel): void {
  const items = store.snapshot.clearanceItems.slice().sort((a, b) => b.createdAt - a.createdAt);
  if (items.length === 0) {
    el('#clearanceList').innerHTML = `<div class="empty"><b>${model.lang === 'zh' ? '清货清单为空' : 'Clearance list is empty'}</b>
      <span>${model.lang === 'zh' ? '在预警页对仍有库存的酒品点击“清货”后会出现在这里。' : 'Add products with stock from alerts.'}</span></div>`;
    return;
  }
  el('#clearanceList').innerHTML = items.map(item => {
    const product = productById(model, item.spiritId);
    const name = product ? nameOf(product, model.lang) : item.spiritId;
    const order = item.salesOrderId ? store.snapshot.salesOrders.find(entry => entry.id === item.salesOrderId) : undefined;
    const statusLabel = item.status === 'pending'
      ? (model.lang === 'zh' ? '待清货' : 'Pending')
      : item.status === 'sold'
      ? (model.lang === 'zh' ? '已清货' : 'Sold')
      : (model.lang === 'zh' ? '已移除' : 'Removed');
    const actions = item.status === 'pending'
      ? `<button class="btn-primary sm" data-cl-act="sell" data-cl="${item.id}">${model.lang === 'zh' ? '生成清货销售单' : 'Create clearance order'}</button>
         <button class="btn-ghost sm" data-cl-act="remove" data-cl="${item.id}">${model.lang === 'zh' ? '移除' : 'Remove'}</button>`
      : '';
    return `<div class="doc-card" data-cl="${item.id}">
      <div class="doc-head"><b>${esc(name)}</b><span class="st st-${item.status}">${statusLabel}</span><span class="dim">${shortDate(model, item.createdAt)}</span></div>
      <div class="doc-line"><span>${model.lang === 'zh' ? '仓库' : 'Warehouse'}</span><span>${warehouseNameOf(model, item.warehouse)}</span></div>
      <div class="doc-line"><span>${model.lang === 'zh' ? '数量' : 'Quantity'}</span><span>${item.soldBottles ?? item.bottles} ${t(model, 'bottle')}</span></div>
      ${order ? `<div class="doc-line"><span>${model.lang === 'zh' ? '清货销售单' : 'Order'}</span><span>#${esc(order.orderNo ?? order.id)} · ${money(order.revenueFen)}</span></div>` : ''}
      ${actions ? `<div class="doc-actions">${actions}</div>` : ''}
    </div>`;
  }).join('');
}

/* ---------- 记一笔 ---------- */
/** 酒品下拉里的「新建商品」占位值，选中即打开新建商品表单 */
const NEW_PRODUCT_VALUE = '__new__';

function fillRecord(model: ViewModel): void {
  const spirit = select('#recSpirit');
  const keepSpirit = spirit.value;
  spirit.innerHTML =
    `<option value="${NEW_PRODUCT_VALUE}">${t(model, 'newProductOption')}</option>` + recordOptionHtml(model);
  if (keepSpirit && model.products.some(product => product.id === keepSpirit)) {
    spirit.value = keepSpirit;
  } else if (model.products[0]) {
    spirit.value = model.products[0].id;
  }

  const options = WAREHOUSES
    .map(id => `<option value="${id}">${t(model, id === 'store' ? 'whStore' : id === 'warehouse' ? 'whWarehouse' : 'whConsign')}</option>`)
    .join('');
  const from = select('#recWh');
  const keepFrom = from.value || 'store';
  from.innerHTML = options;
  from.value = keepFrom;

  const to = select('#recTo');
  const keepTo = to.value || 'warehouse';
  to.innerHTML = options;
  to.value = keepTo;
}

function recordProduct(model: ViewModel): Product | undefined {
  const id = select('#recSpirit').value;
  // 选的是「新建商品」占位项时不能回退到第一款酒，否则会把流水记到别的商品上
  if (id === NEW_PRODUCT_VALUE) return undefined;
  return productById(model, id) ?? model.products[0];
}

function recordQuantity(product: Product): number {
  return intOf(input('#recCase')) * product.bottlesPerCase + intOf(input('#recBottle'));
}

function syncRecord(forcePrice: boolean): void {
  const model = vm();
  const product = recordProduct(model);
  syncRecordDisplay(model);
  if (!product) return;
  const stock = stockOf(model, product.id);
  const wh = select('#recWh').value as SellableWarehouse;
  const whNow = stock.byWarehouse[wh] ?? 0;

  // 单仓记账必须分别显示本仓与合计，避免把合计数当成当前仓位数
  el('#recordStockHint').textContent = ui.recordType === 'transit-in' || ui.recordType === 'transit-arrive'
    ? `${t(model, 'whTransit')} ${qtyText(model, stock.inTransit, product)} · ${t(model, 'whTotal')} ${qtyText(model, stock.totalBottles, product)}`
    : `${warehouseNameOf(model, wh)} ${qtyText(model, whNow, product)} · ${t(model, 'whTotal')} ${qtyText(model, stock.totalBottles, product)}`;
  document.querySelectorAll<HTMLElement>('#recType button').forEach(button => {
    button.classList.toggle('on', button.dataset.rt === ui.recordType);
  });
  el('#recWhWrap').hidden = ui.recordType === 'transit-in';
  el('#recFromWrap').hidden = ui.recordType === 'transit-arrive';
  el('#recToWrap').hidden = ui.recordType !== 'move' && ui.recordType !== 'exchange' && ui.recordType !== 'transit-arrive';
  el('#recToLabel').textContent = ui.recordType === 'transit-arrive' ? t(model, 'fWhToArrive') : t(model, 'fWhTo');
  el('#recPriceWrap').hidden =
    ui.recordType === 'move' || ui.recordType === 'check' || ui.recordType === 'exchange' || ui.recordType === 'transit-arrive';
  el('#recNoteWrap').hidden = ui.recordType === 'check';
  const priceLabelMap: Record<string, string> = {
    out: t(model, 'fPrice'),
    return: t(model, 'fPrice'),
    'supplier-return': t(model, 'fCost'),
    damage: t(model, 'fCost'),
    internal: t(model, 'fCost'),
    'transit-in': t(model, 'fCost')
  };
  el('#priceLabel').textContent = priceLabelMap[ui.recordType] ?? t(model, 'fCost');
  const submitLabelMap: Record<string, string> = {
    in: t(model, 'confirmIn'),
    out: t(model, 'confirmOut'),
    move: t(model, 'confirmMove'),
    check: t(model, 'confirmCheck'),
    return: t(model, 'confirmReturn'),
    exchange: t(model, 'confirmExchange'),
    damage: t(model, 'confirmDamage'),
    'supplier-return': t(model, 'confirmSupplierReturn'),
    internal: t(model, 'confirmInternal'),
    'transit-in': t(model, 'confirmTransitIn'),
    'transit-arrive': t(model, 'confirmTransitArrive')
  };
  el('#recSubmit').textContent = submitLabelMap[ui.recordType] ?? t(model, 'confirmCheck');

  const context = `${ui.recordType}:${product.id}`;
  if (forcePrice || context !== ui.priceContext) {
    ui.priceContext = context;
    const fallback = ui.recordType === 'out' ? product.referencePriceFen : stock.averageCostFen || product.referencePriceFen;
    input('#recPrice').value = (fallback / 100).toFixed(2);
  }

  const quantity = recordQuantity(product);
  const priceFen = yuanToFen(input('#recPrice').value) ?? 0;
  const sum = el('#recSum');
  if (ui.recordType === 'transit-in') {
    sum.innerHTML = `<span>${t(model, 'whTransit')}</span><b>${qtyText(model, stock.inTransit, product)} → ${qtyText(model, stock.inTransit + quantity, product)}</b>`;
  } else if (ui.recordType === 'transit-arrive') {
    const to = select('#recTo').value as SellableWarehouse;
    const targetNow = stock.byWarehouse[to];
    sum.innerHTML = `<span>${t(model, 'whTransit')} ${qtyText(model, stock.inTransit, product)} → ${qtyText(model, Math.max(0, stock.inTransit - quantity), product)} · ${warehouseNameOf(model, to)} ${qtyText(model, targetNow, product)} → ${qtyText(model, targetNow + quantity, product)}</span>`;
  } else if (ui.recordType === 'in' || ui.recordType === 'return') {
    sum.innerHTML = `<span>${warehouseNameOf(model, wh)}</span><b>${qtyText(model, whNow, product)} → ${qtyText(model, whNow + quantity, product)}</b>`;
  } else if (ui.recordType === 'out' || ui.recordType === 'damage' || ui.recordType === 'supplier-return' || ui.recordType === 'internal') {
    const profit = (priceFen - stock.averageCostFen) * quantity;
    const after = Math.max(0, whNow - quantity);
    const moveText = `${warehouseNameOf(model, wh)} ${qtyText(model, whNow, product)} → ${qtyText(model, after, product)}`;
    if (ui.recordType === 'out') {
      sum.innerHTML = `<span>${t(model, 'dealUnitPrice')} ${money(priceFen)} × ${quantity} · ${moveText}</span><b class="${profit >= 0 ? 'up' : 'down'}">${signedMoney(profit)}</b>`;
    } else {
      sum.innerHTML = `<span>${moveText}</span><b>−${qtyText(model, quantity, product)}</b>`;
    }
  } else if (ui.recordType === 'move') {
    const to = select('#recTo').value as SellableWarehouse;
    const toNow = stock.byWarehouse[to] ?? 0;
    sum.innerHTML = `<span>${warehouseNameOf(model, wh)} ${qtyText(model, whNow, product)} → ${qtyText(model, Math.max(0, whNow - quantity), product)} · ${warehouseNameOf(model, to)} ${qtyText(model, toNow, product)} → ${qtyText(model, toNow + quantity, product)}</span>`;
  } else {
    const delta = quantity - whNow;
    sum.innerHTML = `<span>${warehouseNameOf(model, wh)} ${qtyText(model, whNow, product)} → ${qtyText(model, quantity, product)} · ${t(model, 'diff')}</span><b>${delta >= 0 ? '+' : '−'}${qtyText(model, Math.abs(delta), product)}</b>`;
  }
}

function openProductForm(): void {
  el<HTMLFormElement>('#productForm').reset();
  select('#productCategory').value = 'baijiu';
  input('#productBpc').value = '6';
  input('#productSafety').value = '0';
  el('#productMask').hidden = false;
  window.setTimeout(() => input('#productName').focus(), 0);
}

function closeProductForm(): void {
  el('#productMask').hidden = true;
}

function saveRecordProduct(event: SubmitEvent): void {
  event.preventDefault();
  const model = vm();
  const name = input('#productName').value.trim();
  if (!name) {
    showToast(t(model, 'productNameRequired'));
    input('#productName').focus();
    return;
  }

  const bpcRaw = input('#productBpc').value.trim();
  const bottlesPerCase = Number(bpcRaw);
  if (!/^\d+$/.test(bpcRaw) || !Number.isSafeInteger(bottlesPerCase) || bottlesPerCase < 1) {
    showToast(t(model, 'productInvalidBpc'));
    input('#productBpc').focus();
    return;
  }

  const referencePriceFen = yuanToFen(input('#productRefPrice').value);
  if (referencePriceFen === null) {
    showToast(t(model, 'errorInvalidPrice'));
    input('#productRefPrice').focus();
    return;
  }

  const safetyRaw = input('#productSafety').value.trim();
  const safetyStockBottles = Number(safetyRaw);
  if (!/^\d+$/.test(safetyRaw) || !Number.isSafeInteger(safetyStockBottles)) {
    showToast(t(model, 'productInvalidSafety'));
    input('#productSafety').focus();
    return;
  }

  const brand = input('#productBrand').value.trim();
  const spec = input('#productSpec').value.trim();
  const barcode = input('#productBarcode').value.trim();
  const normalizedName = name.toLowerCase();
  const normalizedSpec = spec.toLowerCase();
  const duplicate = model.products.some(product =>
    (product.nameZh.trim().toLowerCase() === normalizedName || product.nameEn.trim().toLowerCase() === normalizedName)
    && (product.spec ?? '').trim().toLowerCase() === normalizedSpec
  );
  if (duplicate) {
    showToast(t(model, 'productDuplicate'));
    input('#productName').focus();
    return;
  }
  if (barcode && model.products.some(product => product.barcode && product.barcode === barcode)) {
    showToast(model.lang === 'zh' ? '该条码已被其它酒品使用' : 'This barcode is already used');
    input('#productBarcode').focus();
    return;
  }

  const product = store.addProduct({
    nameZh: name,
    nameEn: name,
    category: select('#productCategory').value as Category,
    bottlesPerCase,
    referencePriceFen,
    safetyStockBottles,
    ...(brand ? { brandZh: brand, brandEn: brand } : {}),
    ...(spec ? { spec } : {}),
    ...(barcode ? { barcode } : {})
  });
  closeProductForm();
  // 先按最新商品列表重建下拉，新商品才会成为一个可选中的真正选项
  fillRecord(vm());
  select('#recSpirit').value = product.id;
  ui.priceContext = '';
  syncRecord(true);
  addLog('新建商品', name, undefined, `${bottlesPerCase}瓶/件${barcode ? ` · 条码 ${barcode}` : ''}`);
  showToast(`${t(model, 'productCreated')} · ${nameOf(product, model.lang)}`);
}

function openRecord(type: RecType = 'in', spiritId?: string): void {
  const model = vm();
  ui.recordType = type;
  fillRecord(model);
  if (spiritId && model.products.some(product => product.id === spiritId)) {
    select('#recSpirit').value = spiritId;
  }
  input('#recCase').value = '1';
  input('#recBottle').value = '0';
  input('#recNote').value = '';
  closeAll();
  ui.priceContext = '';
  syncRecord(true);
  window.setTimeout(() => openSheet('recordSheet'), 20);
}

interface RecordDraft {
  type: RecType;
  spiritId: string;
  warehouse: SellableWarehouse;
  to: SellableWarehouse;
  cases: number;
  bottles: number;
  note: string;
  price: string;
}

function captureRecordDraft(): RecordDraft {
  return {
    type: ui.recordType,
    spiritId: select('#recSpirit').value,
    warehouse: select('#recWh').value as SellableWarehouse,
    to: select('#recTo').value as SellableWarehouse,
    cases: intOf(input('#recCase')),
    bottles: intOf(input('#recBottle')),
    note: input('#recNote').value.trim(),
    price: input('#recPrice').value
  };
}

function draftQuantity(draft: RecordDraft, product: Product): number {
  return draft.cases * product.bottlesPerCase + draft.bottles;
}

/* ---------- 通用二次确认 ---------- */
let confirmAction: (() => void) | null = null;

function askConfirm(options: { title: string; body: string; confirmLabel?: string; onConfirm: () => void }): void {
  confirmAction = options.onConfirm;
  el('#confirmTitle').textContent = options.title;
  el('#confirmBody').textContent = options.body;
  el('#confirmOk').textContent = options.confirmLabel ?? t(vm(), 'confirmOk');
  el('#confirmMask').hidden = false;
}

function closeConfirm(): void {
  confirmAction = null;
  el('#confirmMask').hidden = true;
}

function submitRecord(confirmedZero = false): void {
  const model = vm();
  // 盘点留空不再等同于清零：必须显式填写件数或瓶数
  if (ui.recordType === 'check' && input('#recCase').value.trim() === '' && input('#recBottle').value.trim() === '') {
    showToast(t(model, 'checkEmptyQty'));
    input('#recCase').focus();
    return;
  }
  const cases = strictIntOf(input('#recCase'));
  const bottles = strictIntOf(input('#recBottle'));
  if (cases === null || bottles === null) {
    showToast(model.lang === 'zh' ? '件数和瓶数必须是大于等于 0 的整数' : 'Cases and bottles must be non-negative integers');
    return;
  }
  const draft = captureRecordDraft();
  const product = productById(model, draft.spiritId);
  if (!product) {
    showToast(model.lang === 'zh' ? '请先选择酒品，或点「＋ 新建商品」' : 'Pick a product or create a new one first');
    return;
  }
  const quantity = draftQuantity(draft, product);

  // 销售角色不能直接做出入库/调拨/报损，避免绕过销售单与审批
  const salesBlocked: RecType[] = ['in', 'out', 'move', 'return', 'exchange', 'damage', 'supplier-return', 'internal', 'transit-in', 'transit-arrive'];
  if (currentRole === 'sales' && salesBlocked.includes(draft.type)) {
    showToast(model.lang === 'zh'
      ? '销售角色不能直接用记一笔改动库存，出货请走销售单，入库/调拨请找仓管'
      : 'Sales role cannot change stock directly; use sales orders for outbound');
    return;
  }

  if (draft.type !== 'check' && quantity <= 0) {
    showToast(t(model, 'errorInvalidQuantity'));
    return;
  }
  if (draft.type === 'move' && draft.warehouse === draft.to) {
    showToast(t(model, 'errorInvalidWarehouse'));
    return;
  }
  if (['in', 'out', 'return', 'supplier-return', 'damage', 'internal', 'transit-in'].includes(draft.type) && yuanToFen(draft.price) === null) {
    showToast(t(model, 'errorInvalidPrice'));
    return;
  }

  // 明确填 0 会清空该仓位：先说明影响，再由操作员确认
  if (draft.type === 'check' && !confirmedZero) {
    const whNow = stockOf(model, product.id).byWarehouse[draft.warehouse];
    if (quantity === 0 && whNow > 0) {
      askConfirm({
        title: t(model, 'checkZeroTitle'),
        body: model.lang === 'zh'
          ? `${warehouseNameOf(model, draft.warehouse)} 现有 ${whNow} 瓶，${t(model, 'checkZeroReason')}`
          : `${warehouseNameOf(model, draft.warehouse)} holds ${whNow} bottles. ${t(model, 'checkZeroReason')}`,
        confirmLabel: t(model, 'confirmZero'),
        onConfirm: () => submitRecord(true)
      });
      return;
    }
  }

  const criticalTypes: RecType[] = ['check', 'damage', 'supplier-return'];
  if (criticalTypes.includes(draft.type) && currentRole !== 'boss') {
    const priceFen = ['in', 'out', 'return', 'supplier-return', 'damage', 'internal'].includes(draft.type)
      ? (yuanToFen(draft.price) ?? 0)
      : 0;
    const request = store.submitApproval({
      kind: draft.type as ApprovalRequest['kind'],
      spiritId: product.id,
      warehouse: draft.warehouse,
      cases: draft.cases,
      bottles: draft.bottles,
      quantity,
      priceFen,
      ...(draft.note ? { note: draft.note } : {}),
      applicantRole: currentRole as UserRole
    });
    addLog('提交审批申请', `${approvalKindLabel(model, request.kind)} · ${nameOf(product, model.lang)}`, undefined, `${quantity}瓶 · 待老板审批`);
    closeAll();
    showToast(model.lang === 'zh'
      ? `申请已提交（${request.id}），老板可在审批中心处理`
      : `Request ${request.id} submitted for owner approval`);
    return;
  }

  doSubmitRecord(currentRole, draft);
}

function doSubmitRecord(operatorRole: Role = currentRole, draft = captureRecordDraft(), approved = false): boolean {
  const model = vm();
  const product = productById(model, draft.spiritId);
  if (!product) return false;
  const { type, warehouse, to, cases, bottles, note } = draft;
  const quantity = draftQuantity(draft, product);

  if (type === 'exchange') {
    showToast(model.lang === 'zh' ? '换货功能开发中，本次未修改库存' : 'Exchange is under development; stock was not changed');
    return false;
  }

  let priceFen = 0;
  if (['in', 'out', 'return', 'supplier-return', 'damage', 'internal', 'transit-in'].includes(type)) {
    const parsed = yuanToFen(draft.price);
    if (parsed === null) {
      showToast(t(model, 'errorInvalidPrice'));
      return false;
    }
    priceFen = parsed;
  }

  const ctx = { now: Date.now(), nextId: () => store.nextId() };
  const inventory = store.inventory();
  const base = { warehouse, cases, bottles, ...(note ? { note } : {}) };

  let result;
  if (type === 'in') {
    result = receiveStock(inventory, product, { ...base, unitCostFen: priceFen }, ctx);
  } else if (type === 'out') {
    result = issueStock(inventory, product, { ...base, unitPriceFen: priceFen }, ctx);
  } else if (type === 'move') {
    result = transferStock(inventory, product, { from: warehouse, to, cases, bottles, ...(note ? { note } : {}) }, ctx);
  } else if (type === 'check') {
    result = adjustStock(inventory, product, {
      warehouse,
      kind: 'stocktake',
      physicalBottles: quantity,
      ...(note ? { note } : {})
    }, ctx);
  } else if (type === 'return') {
    result = receiveStock(inventory, product, { ...base, unitCostFen: priceFen }, ctx);
  } else if (type === 'damage') {
    result = issueStock(inventory, product, { ...base, unitPriceFen: 0 }, ctx);
  } else if (type === 'supplier-return') {
    result = issueStock(inventory, product, { ...base, unitPriceFen: priceFen }, ctx);
  } else if (type === 'transit-in') {
    result = receiveStock(inventory, product, { warehouse: 'transit', cases, bottles, unitCostFen: priceFen, ...(note ? { note } : {}) }, ctx);
  } else if (type === 'transit-arrive') {
    result = arriveFromTransit(inventory, product, { to, cases, bottles, ...(note ? { note } : {}) }, ctx);
  } else {
    result = issueStock(inventory, product, { ...base, unitPriceFen: 0 }, ctx);
  }

  if (!result.ok) {
    const key = errorKey(result.error.code);
    showToast(key ? t(model, key) : result.error.message);
    return false;
  }

  const actionNames: Record<string, string> = {
    in: '入库', out: '出库', move: '调拨', check: '盘点', return: '销售退货',
    damage: '破损', 'supplier-return': '供应商退货', internal: '内部领用',
    'transit-in': '在途入库', 'transit-arrive': '在途到货'
  };
  const beforeStock = stockOf(model, product.id);
  const beforeTotal = beforeStock.totalBottles;

  const entries = result.value;
  closeAll();
  store.commit(entries);
  const fresh = vm();
  const freshStock = stockOf(fresh, product.id);
  const afterTotal = freshStock.totalBottles;
  const logistics = type === 'transit-in' || type === 'transit-arrive';
  addLog(
    actionNames[type] ?? type,
    nameOf(product, model.lang),
    logistics ? `${beforeStock.inTransit}瓶在途` : `${beforeTotal}瓶`,
    logistics
      ? `${freshStock.inTransit}瓶在途${type === 'transit-arrive' ? ` · ${warehouseNameOf(fresh, to)} ${freshStock.byWarehouse[to]}瓶` : ''}`
      : `${afterTotal}瓶（${type === 'move' ? `-${quantity}` : `${afterTotal - beforeTotal >= 0 ? '+' : ''}${afterTotal - beforeTotal}`}）`,
    operatorRole
  );
  let message = '';
  if (type === 'transit-in') {
    message = `${t(fresh, 'whTransit')} +${qtyText(fresh, quantity, product)} · ${t(fresh, 'whTransit')} ${qtyText(fresh, freshStock.inTransit, product)}`;
  } else if (type === 'transit-arrive') {
    message = `${t(fresh, 'whTransit')} → ${warehouseNameOf(fresh, to)} ${qtyText(fresh, quantity, product)} · ${t(fresh, 'whTransit')} ${qtyText(fresh, freshStock.inTransit, product)}`;
  } else if (type === 'in') {
    message = `${t(fresh, 'flowIn')} ${qtyText(fresh, quantity, product)} · ${t(fresh, 'stockAfter')} ${qtyText(fresh, stockOf(fresh, product.id).totalBottles, product)}`;
  } else if (type === 'out') {
    const profit = entries[0]?.grossProfitFen ?? 0;
    message = `${t(fresh, 'flowOut')} ${qtyText(fresh, quantity, product)} · ${t(fresh, 'profit')} ${signedMoney(profit)}`;
  } else if (type === 'move') {
    message = `${t(fresh, 'flowMoveOut')} ${qtyText(fresh, quantity, product)} · ${warehouseNameOf(fresh, warehouse)} → ${warehouseNameOf(fresh, to)}`;
  } else if (type === 'check') {
    const delta = entries[0]?.bottlesDelta ?? 0;
    message = `${t(fresh, 'flowCheck')} · ${t(fresh, 'diff')} ${delta >= 0 ? '+' : '−'}${qtyText(fresh, Math.abs(delta), product)}`;
  } else {
    const labelMap: Record<string, string> = {
      return: t(fresh, 'flowReturn'),
      damage: t(fresh, 'flowDamage'),
      'supplier-return': t(fresh, 'flowSupplierReturn'),
      internal: t(fresh, 'flowInternal')
    };
    message = `${labelMap[type] ?? type} ${qtyText(fresh, quantity, product)}`;
  }
  showToast(approved ? `${fresh.lang === 'zh' ? '已批准并执行' : 'Approved'} · ${message}` : message, entries[0]?.id);
  return true;
}

function warehouseNameOf(model: ViewModel, id: WarehouseId): string {
  return t(
    model,
    id === 'store' ? 'whStore' : id === 'warehouse' ? 'whWarehouse' : id === 'transit' ? 'whTransit' : 'whConsign'
  );
}

/* ---------- Toast / 撤销 ---------- */
let toastTimer: number | undefined;
let undoInterval: number | undefined;

function clearToastTimers(): void {
  if (toastTimer !== undefined) window.clearTimeout(toastTimer);
  if (undoInterval !== undefined) window.clearInterval(undoInterval);
  toastTimer = undefined;
  undoInterval = undefined;
}

function showToast(message: string, undoEntryId?: string): void {
  const model = vm();
  const toast = el('#toast');
  clearToastTimers();
  toast.innerHTML = '';
  toast.append(document.createTextNode(message));
  ui.lastUndo = undoEntryId ?? null;

  if (undoEntryId) {
    const deadline = Date.now() + 60_000;
    const button = document.createElement('button');
    button.id = 'undoBtn';
    button.innerHTML = `${t(model, 'undo')} <span id="undoSec">60</span>s`;
    button.addEventListener('click', () => undo(undoEntryId));
    toast.append(button);
    undoInterval = window.setInterval(() => {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      const seconds = document.querySelector('#undoSec');
      if (seconds) seconds.textContent = String(left);
      if (left <= 0) {
        clearToastTimers();
        ui.lastUndo = null;
        toast.classList.remove('on');
      }
    }, 1000);
  } else {
    toastTimer = window.setTimeout(() => toast.classList.remove('on'), 2600);
  }
  toast.classList.add('on');
}

function undo(entryId: string): void {
  const model = vm();
  try {
    store.reverse(entryId);
    clearToastTimers();
    ui.lastUndo = null;
    showToast(t(vm(), 'undoDone'));
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    const key = errorKey(code);
    showToast(key ? t(model, key) : t(model, 'errorCannotReverse'));
  }
}

/* ---------- 浮层 ---------- */
function openSheet(id: string): void {
  el('#backdrop').classList.add('on');
  el(`#${id}`).classList.add('on');
}

function closeAll(): void {
  el('#productMask').hidden = true;
  el('#backdrop').classList.remove('on');
  document.querySelectorAll<HTMLElement>('.sheet').forEach(sheet => sheet.classList.remove('on'));
  el('#p1pop').classList.remove('on');
}

function closeModal(): void {
  el('#alertModal').classList.remove('on');
  el('#backdrop').classList.remove('on');
  window.setTimeout(maybeShowP1, 500);
}

function openDetail(id: string): void {
  ui.selected = id;
  renderPanel();
  const model = vm();
  const product = productById(model, id);
  if (!product) return;
  el('#detailBody').innerHTML = detailHtml(model, product, true, ui.chartRange, ui.chartTable);
  bindDetail(el('#detailBody'), product, true);
  openSheet('detailSheet');
}

function refreshDetail(product: Product, mobile: boolean): void {
  const model = vm();
  const html = detailHtml(model, product, mobile, ui.chartRange, ui.chartTable);
  if (mobile) {
    el('#detailBody').innerHTML = html;
    bindDetail(el('#detailBody'), product, true);
  } else {
    el('#panelBody').innerHTML = html;
    bindDetail(el('#panelBody'), product, false);
  }
}

function bindDetail(root: HTMLElement, product: Product, mobile: boolean): void {
  root.querySelectorAll<HTMLElement>('[data-range]').forEach(button => {
    button.addEventListener('click', event => {
      event.stopPropagation();
      ui.chartRange = Number(button.dataset.range ?? 30);
      refreshDetail(product, mobile);
    });
  });
  root.querySelectorAll<HTMLElement>('[data-chartmode]').forEach(button => {
    button.addEventListener('click', event => {
      event.stopPropagation();
      ui.chartTable = !ui.chartTable;
      refreshDetail(product, mobile);
    });
  });
  root.querySelector<HTMLElement>('[data-fav-toggle]')?.addEventListener('click', event => {
    event.stopPropagation();
    store.toggleWatch(product.id);
    refreshDetail(product, mobile);
  });
}

/* ---------- P0 / P1 ---------- */
function renderP0(alert: ReturnType<typeof store.alerts>[number]): void {
  const model = vm();
  const product = productById(model, alert.spiritId);
  el('#p0Badge').textContent = t(model, 'p0Badge');
  el('#p0Type').textContent = t(model, 'p0StockType');
  el('#p0Title').textContent = alertTitle(model, alert);
  el('#p0Reason').textContent = alertReason(model, alert);
  const rows: Array<[string, string]> = [
    [t(model, 'scopeLabel'), `${product ? nameOf(product, model.lang) : alert.spiritId} · ${t(model, 'alertScope')}`],
    [t(model, 'thresholdLabel'), alertThresholdText(model, alert)],
    [t(model, 'source'), t(model, 'source')],
    [t(model, 'updated'), `${shortDate(model, alert.createdAt)} ${shortTime(model, alert.createdAt)}`]
  ];
  el('#p0Grid').innerHTML = rows
    .map(([key, value]) => `<div><label>${esc(key)}</label><span>${esc(value)}</span></div>`)
    .join('');
  el('#p0Detail').onclick = () => {
    closeModal();
    if (product) openDetail(product.id);
  };
  el('#backdrop').classList.add('on');
  el('#alertModal').classList.add('on');
}

function maybeShowP0(): void {
  const now = Date.now();
  // 只对仍未处理的 P0 强提醒：已忽略/已处理的、以及“稍后”中的不再弹窗
  const alert = store
    .alerts()
    .find(item => item.level === 'P0' && item.status === 'open' && now - (store.p0Seen[item.key] ?? 0) > DAY);
  if (!alert) return;
  store.markP0Seen(alert.key);
  renderP0(alert);
}

function renderP1(alert: ReturnType<typeof store.alerts>[number]): void {
  const model = vm();
  el('#p1Type').textContent = t(model, 'p0StockType');
  el('#p1Time').textContent = shortTime(model, alert.createdAt);
  el('#p1Title').textContent = alertTitle(model, alert);
  el('#p1Reason').textContent = alertReason(model, alert);
  const hide = (): void => el('#p1pop').classList.remove('on');
  el('#p1View').onclick = () => {
    hide();
    openDetail(alert.spiritId);
  };
  el('#p1Later').onclick = () => {
    hide();
    store.snoozeAlert(alert.key, 24);
    showToast(t(model, 'laterState'));
  };
  el('#p1Mute').onclick = () => {
    hide();
    store.acknowledge(alert.key);
    showToast(t(vm(), 'muteState'));
  };
  el('#p1Close').onclick = hide;
  el('#p1pop').classList.add('on');
  // 15 秒后自动收起，避免常驻遮挡底部操作
  window.clearTimeout(p1AutoHide);
  p1AutoHide = window.setTimeout(hide, 15_000);
}

let p1AutoHide = 0;

function maybeShowP1(): void {
  if (ui.p1Shown || el('#alertModal').classList.contains('on')) return;
  if (document.querySelector('.sheet.on')) return;
  const model = vm();
  const alert = activeAlerts(model).find(item => item.level === 'P1');
  if (!alert) return;
  ui.p1Shown = true;
  renderP1(alert);
}

/* ---------- 视图 ---------- */
function setView(view: View): void {
  // 报表只对老板和财务开放，避免通过脚本或残留入口切到无权限页面
  if (view === 'report' && currentRole !== 'boss' && currentRole !== 'finance') {
    showToast(vm().lang === 'zh' ? '当前角色没有报表权限' : 'This role cannot view reports');
    return;
  }
  ui.view = view;
  document.querySelectorAll<HTMLElement>('.view').forEach(section => {
    section.hidden = section.id !== `view-${view}`;
  });
  document.querySelectorAll<HTMLElement>('.tab').forEach(tab => {
    const target = tab.dataset.view;
    tab.classList.toggle('on', target === view || (target === 'restock' && view === 'clearance'));
  });
  document.querySelectorAll<HTMLElement>('#docSeg button').forEach(button => {
    button.classList.toggle('on', (button.dataset.doc === 'clearance') === (view === 'clearance'));
  });
  if (view === 'approval') {
    const unseen = store.snapshot.approvalRequests.filter(
      request => request.applicantRole === currentRole && request.status !== 'pending' && !request.applicantSeen
    );
    if (unseen.length > 0) {
      store.markApprovalsSeen(currentRole);
      showToast(vm().lang === 'zh' ? `${unseen.length} 条申请已有处理结果` : `${unseen.length} request(s) processed`);
    }
  }
  if (view !== 'stock') closeAll();
  window.scrollTo({ top: 0 });
}

/* ---------- 日志和审批（顶层，供 submitRecord 使用） ---------- */
interface LogEntry {
  id: string;
  time: number;
  user: string;
  role: Role;
  action: string;
  target: string;
  before?: string;
  after?: string;
}

function getLogs(): LogEntry[] {
  try {
    return JSON.parse(localStorage.getItem('chuncang-logs') || '[]');
  } catch { return []; }
}

function addLog(action: string, target: string, before?: string, after?: string, role: Role = currentRole): void {
  const logs = getLogs();
  logs.unshift({
    id: `log_${Date.now()}`,
    time: Date.now(),
    user: role === 'boss' ? '老板' : role === 'sales' ? '销售' : role === 'warehouse' ? '仓管' : '财务',
    role,
    action,
    target,
    before,
    after
  });
  localStorage.setItem('chuncang-logs', JSON.stringify(logs.slice(0, 200)));
}

let editingCustomerId: string | null = null;
let thresholdProductId: string | null = null;
let thresholdAlertKey: string | null = null;

type LogFilter = 'all' | 'in' | 'out' | 'move' | 'stocktake' | 'approval' | 'import';
let logFilter: LogFilter = 'all';

function logCategory(action: string): LogFilter {
  if (action.includes('盘点')) return 'stocktake';
  if (action.includes('审批')) return 'approval';
  if (action.includes('导入')) return 'import';
  if (action.includes('调拨')) return 'move';
  if (action.includes('入库') || action.includes('退货') || action.includes('到货')) return 'in';
  if (action.includes('出库') || action.includes('清货') || action.includes('破损') || action.includes('领用')) return 'out';
  return 'all';
}

function filteredLogs(): LogEntry[] {
  const logs = getLogs();
  return logFilter === 'all' ? logs : logs.filter(log => logCategory(log.action) === logFilter);
}

function renderLogs(): void {
  const model = vm();
  const logs = filteredLogs();
  el('#logBody').innerHTML = logs.length === 0
    ? `<div class="dim" style="text-align:center;padding:20px">${model.lang === 'zh' ? '暂无操作记录' : 'No logs yet'}</div>`
    : logs.map(log => `<div class="log-item">
        <div class="log-time">${new Date(log.time).toLocaleString()}</div>
        <div class="log-action"><span class="log-user">${log.user}</span>${esc(log.action)}</div>
        <div class="log-detail">${esc(log.target)}${log.before ? ` · ${esc(log.before)} → ${esc(log.after ?? '')}` : ''}</div>
      </div>`).join('');
}


/* ---------- 事件 ---------- */
function bind(): void {
  document.querySelectorAll<HTMLElement>('.tab').forEach(tab => {
    tab.addEventListener('click', () => setView((tab.dataset.view ?? 'stock') as View));
  });
  el('#summaryBar').addEventListener('click', () => setView('alert'));
  el('#fabRecord').addEventListener('click', () => openRecord());
  el('#deskRecordBtn').addEventListener('click', () => openRecord());
  // 主题切换
  el('#themeToggle').addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    const next = current === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('chuncang-theme', next);
    el('#themeToggle').textContent = next === 'light' ? '暗黑' : '明亮';
  });
  // 恢复主题
  const savedTheme = localStorage.getItem('chuncang-theme');
  if (savedTheme === 'light') {
    document.documentElement.setAttribute('data-theme', 'light');
    el('#themeToggle').textContent = '暗黑';
  }
  // 新用户入口
  el('#entryImport').addEventListener('click', () => openImportDialog());
  el('#entryBackup').addEventListener('click', () => openBackupDialog());
  el('#entryDemo').addEventListener('click', () => {
    const model = vm();
    if (!confirm(model.lang === 'zh'
      ? '重置为演示数据？当前库存、订单和客户都会被演示数据替换。'
      : 'Reset to demo data? Current stock, orders and customers will be replaced.')) return;
    store.resetDemo();
    ui.compare = [];
    ui.selected = null;
    el('#entryBar').style.display = 'none';
    showToast(model.lang === 'zh' ? '已重置为演示数据' : 'Demo data reset');
  });

  // ===== 角色权限系统 =====
  function applyRole(role: Role): void {
    currentRole = role;
    localStorage.setItem('chuncang-role', role);
    (el('#roleSelect') as HTMLSelectElement).value = role;
    // 权限控制：仓管不能改销售单，销售不能改盘点结果
    const isBoss = role === 'boss';
    const isSales = role === 'sales';
    const isWarehouse = role === 'warehouse';
    const isFinance = role === 'finance';
    // 记一笔按钮：仓管只能入库/出库/调拨/盘点，销售只能出库
    el('#deskRecordBtn').style.display = isFinance ? 'none' : '';
    // 报表：财务和老板可见
    document.querySelectorAll('[data-view="report"]').forEach(el => {
      (el as HTMLElement).style.display = (isBoss || isFinance) ? '' : 'none';
    });
    // 设置：只有老板可见
    document.querySelectorAll('[data-view="setting"]').forEach(el => {
      (el as HTMLElement).style.display = isBoss ? '' : 'none';
    });
    // 盘点：老板和仓管
    document.querySelectorAll('[data-view="stocktake"]').forEach(el => {
      (el as HTMLElement).style.display = (isBoss || isWarehouse) ? '' : 'none';
    });
  }

  el('#roleSelect').addEventListener('change', (event) => {
    const role = (event.target as HTMLSelectElement).value as Role;
    if (roleLocked) {
      (event.target as HTMLSelectElement).value = currentRole;
      showToast(vm().lang === 'zh'
        ? '已登录云端账号，角色由账号决定，不能在本地切换'
        : 'Signed in to the cloud: the role comes from your account');
      return;
    }
    applyRole(role);
    // 切换角色后回到库存页，避免上一角色已渲染的报表/台账内容残留
    closeAll();
    setView('stock');
    showToast(vm().lang === 'zh' ? `已切换为${(event.target as HTMLSelectElement).selectedOptions[0]?.text}` : `Role switched`);
    renderAll();
  });
  applyRole(currentRole);


  // ===== 操作日志 =====
  interface LogEntry {
    id: string;
    time: number;
    user: string;
    role: Role;
    action: string;
    target: string;
    before?: string;
    after?: string;
  }

  el('#logBtn').addEventListener('click', () => {
    logFilter = 'all';
    const filterNode = document.querySelector<HTMLSelectElement>('#logFilter');
    if (filterNode) filterNode.value = 'all';
    renderLogs();
    el('#logPanel').hidden = false;
  });
  el('#logClose').addEventListener('click', () => {
    el('#logPanel').hidden = true;
  });
  const logFilterNode = document.querySelector<HTMLSelectElement>('#logFilter');
  if (logFilterNode) {
    logFilterNode.addEventListener('change', () => {
      logFilter = logFilterNode.value as LogFilter;
      renderLogs();
    });
  }
  const logExportNode = document.querySelector<HTMLElement>('#logExportBtn');
  if (logExportNode) {
    logExportNode.addEventListener('click', () => {
      const model = vm();
      const rows = filteredLogs();
      if (rows.length === 0) {
        showToast(model.lang === 'zh' ? '没有可导出的日志' : 'No logs to export');
        return;
      }
      const header = model.lang === 'zh'
        ? ['时间', '操作人', '动作', '对象', '操作前', '操作后']
        : ['Time', 'User', 'Action', 'Target', 'Before', 'After'];
      downloadCsv(
        model.lang === 'zh' ? `醇藏操作日志-${msToDate(Date.now())}.csv` : `chuncang-logs-${msToDate(Date.now())}.csv`,
        [header, ...rows.map(log => [
          new Date(log.time).toLocaleString(),
          log.user,
          log.action,
          log.target,
          log.before ?? '',
          log.after ?? ''
        ])]
      );
      showToast(model.lang === 'zh' ? `已导出 ${rows.length} 条日志` : `Exported ${rows.length} logs`);
    });
  }

  // ===== 审批中心 / 单据中心 =====
  el('#approvalList').addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-ap-act]');
    if (!button?.dataset.ap) return;
    decideApproval(button.dataset.ap, button.dataset.apAct === 'reject' ? 'rejected' : 'approved');
  });
  el('#restockList').addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-ro-act]');
    if (!button?.dataset.ro) return;
    handleRestockAction(button.dataset.ro, button.dataset.roAct === 'receive' ? 'receive' : 'cancel');
  });
  el('#clearanceList').addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-cl-act]');
    if (!button?.dataset.cl) return;
    handleClearanceAction(button.dataset.cl, button.dataset.clAct === 'sell' ? 'sell' : 'remove');
  });
  document.querySelectorAll<HTMLElement>('[data-doc]').forEach(button => {
    button.addEventListener('click', () => setView(button.dataset.doc === 'clearance' ? 'clearance' : 'restock'));
  });
  el('#alertRecords').addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-goto]');
    if (button) setView(button.dataset.goto === 'clearance' ? 'clearance' : 'restock');
  });

  el('#recordSheet').querySelector<HTMLElement>('[data-close]')?.addEventListener('click', closeAll);
  el('#detailSheet').querySelector<HTMLElement>('[data-close]')?.addEventListener('click', closeAll);
  el('#backdrop').addEventListener('click', () => {
    if (el('#alertModal').classList.contains('on')) return;
    closeAll();
  });
  document.querySelectorAll<HTMLElement>('[data-close-modal]').forEach(button => {
    button.addEventListener('click', closeModal);
  });
  el('#refreshBtn').addEventListener('click', () => {
    renderAll();
    showToast(t(vm(), 'refreshed'));
  });

  el('#stockFilters').addEventListener('click', event => {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-filter]');
    if (!target) return;
    ui.filter = (target.dataset.filter ?? 'all') as Filter;
    ui.nav = 'all';
    renderAll();
  });
  el('#stockList').addEventListener('click', event => {
    const card = (event.target as HTMLElement).closest<HTMLElement>('[data-sp]');
    if (card?.dataset.sp) openDetail(card.dataset.sp);
  });
  el('#tableBody').addEventListener('click', event => {
    const checkbox = (event.target as HTMLElement).closest<HTMLInputElement>('[data-cmp]');
    if (checkbox) {
      event.stopPropagation();
      const id = checkbox.dataset.cmp;
      if (!id) return;
      if (checkbox.checked) {
        if (ui.compare.length >= 6) {
          checkbox.checked = false;
          showToast(vm().lang === 'zh' ? '最多对比 6 款' : 'Up to 6 spirits');
          return;
        }
        ui.compare = [...ui.compare, id];
      } else {
        ui.compare = ui.compare.filter(item => item !== id);
      }
      renderTable(vm());
      renderPanel();
      return;
    }
    const row = (event.target as HTMLElement).closest<HTMLElement>('tr[data-sp]');
    if (row?.dataset.sp) {
      ui.selected = row.dataset.sp;
      renderTable(vm());
      renderPanel();
    }
  });
  document.querySelectorAll<HTMLElement>('thead th[data-sort]').forEach(header => {
    header.addEventListener('click', () => {
      const key = header.dataset.sort;
      if (!key) return;
      if (ui.sort === key) ui.sortDir *= -1;
      else {
        ui.sort = key as typeof ui.sort;
        ui.sortDir = key === 'name' ? 1 : -1;
      }
      renderTable(vm());
    });
  });
  input('#chkAll').addEventListener('change', event => {
    const checked = (event.target as HTMLInputElement).checked;
    const model = vm();
    ui.compare = checked ? filtered(model).slice(0, 6).map(product => product.id) : [];
    renderTable(model);
    renderPanel();
  });
  el('#viewMode').addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-mode]');
    if (!button) return;
    ui.mode = (button.dataset.mode ?? 'table') as 'table' | 'aggregate' | 'cards';
    ui.page = 1;
    renderAll();
  });
  // 搜索框：顶部、库存、行情三处共用同一关键字并保持同步
  let searchTimer: number | null = null;
  const searchIds = ['topSearch', 'stockSearch', 'mktSearch'];
  const syncSearch = (value: string): void => {
    ui.q = value;
    ui.page = 1;
    searchIds.forEach(id => {
      const node = document.querySelector<HTMLInputElement>(`#${id}`);
      if (node && node.value !== value) node.value = value;
    });
    const model = vm();
    renderStock(model);
    renderTable(model);
    renderMarket(model);
  };
  searchIds.forEach(id => {
    input(`#${id}`).addEventListener('input', event => {
      const value = (event.target as HTMLInputElement).value;
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => syncSearch(value), 150);
    });
  });
  // 分类 chip
  el('#catChips').addEventListener('click', event => {
    const t = (event.target as HTMLElement).closest<HTMLElement>('[data-cat]');
    if (!t) return;
    ui.cat = (t.dataset.cat ?? 'all') as Category | 'all';
    ui.page = 1; renderAll();
  });
  // 品牌 chip
  el('#brandChips').addEventListener('click', event => {
    const t = (event.target as HTMLElement).closest<HTMLElement>('[data-brand]');
    if (!t) return;
    ui.brand = t.dataset.brand ?? 'all';
    ui.page = 1; renderAll();
  });
  // 仓库 chip
  el('#whChips').addEventListener('click', event => {
    const t = (event.target as HTMLElement).closest<HTMLElement>('[data-wh]');
    if (!t) return;
    ui.wh = t.dataset.wh ?? 'all';
    ui.page = 1; renderAll();
  });
  // 分页
  el('#pagination').addEventListener('click', event => {
    const t = (event.target as HTMLElement).closest<HTMLElement>('[data-pg]');
    if (!t) return;
    const n = Number(t.dataset.pg);
    if (!Number.isFinite(n) || n < 1) return;
    ui.page = n; renderAll();
  });
  el('#compareBtn').addEventListener('click', openCompare);

  el('#alertSeg').addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-astate]');
    if (!button) return;
    ui.alertState = (button.dataset.astate ?? 'todo') as 'todo' | 'done';
    document.querySelectorAll<HTMLElement>('#alertSeg button').forEach(item => {
      item.classList.toggle('on', item === button);
    });
    renderAlerts(vm());
  });

  // ===== 规则配置面板切换 =====
  let rulesOpen = false;
  el('#toggleRulesBtn')?.addEventListener('click', () => {
    rulesOpen = !rulesOpen;
    const body = el('#rulesBody');
    if (body) body.hidden = !rulesOpen;
  });
  // 规则配置 change → 写 store.setAlertConfig
  el('#rulesBody')?.addEventListener('change', event => {
    const node = (event.target as HTMLElement).closest<HTMLElement>('[data-rule]');
    if (!node) return;
    const key = node.dataset.rule!;
    const act = node.dataset.ruleAct!;
    const storeId = 'global' as const;
    if (act === 'enabled') {
      const checkbox = node as HTMLInputElement;
      store.setAlertConfig({ storeId, ruleKey: key, enabled: checkbox.checked });
      showToast(`规则 ${key} ${checkbox.checked ? '启用' : '禁用'}`);
    } else if (act === 'threshold') {
      const input = node as HTMLInputElement;
      const field = node.dataset.ruleField;
      const raw = parseFloat(input.value);
      if (Number.isNaN(raw)) return;
      const thresholdValue = field === 'ratio' ? raw : Math.round(raw);
      store.setAlertConfig({ storeId, ruleKey: key, thresholdValue });
      showToast(`规则 ${key} 阈值已更新`);
    } else if (act === 'level') {
      const sel = node as HTMLSelectElement;
      store.setAlertConfig({ storeId, ruleKey: key, defaultLevel: sel.value as 'P0' | 'P1' | 'P2' });
      showToast(`规则 ${key} 级别已更新`);
    }
    renderAlerts(vm());
    renderAlertRules(vm());
  });

  el('#alertBody').addEventListener('click', event => {
    const model = vm();
    if ((event.target as HTMLElement).closest('#alertMoreBtn')) {
      ui.alertLimit += 50;
      renderAlerts(model);
      return;
    }
    // 预警真实动作按钮
    const alertAct = (event.target as HTMLElement).closest<HTMLElement>('[data-alert-act]');
    if (alertAct) {
      const key = alertAct.dataset.alert;
      const act = alertAct.dataset.alertAct;
      if (!key || !act) return;
      handleAlertAction(key, act);
      return;
    }
    // 旧的操作按钮
    const action = (event.target as HTMLElement).closest<HTMLElement>('[data-act]');
    if (action) {
      const key = action.dataset.id;
      const alert = model.alerts.find(item => item.key === key);
      if (!alert) return;
      if (action.dataset.act === 'view') {
        openDetail(alert.spiritId);
      } else if (action.dataset.act === 'later') {
        store.snoozeAlert(alert.key, 24);
        showToast(t(model, 'laterState'));
      } else if (action.dataset.act === 'mute') {
        store.acknowledge(alert.key);
        showToast(t(vm(), 'muteState'));
      }
      return;
    }
    const card = (event.target as HTMLElement).closest<HTMLElement>('[data-alert]');
    if (card?.dataset.alert) {
      const alert = model.alerts.find(item => item.key === card.dataset.alert);
      if (alert) openDetail(alert.spiritId);
    }
  });

  el('#mktList').addEventListener('click', event => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-mkt]');
    if (row?.dataset.mkt) openDetail(row.dataset.mkt);
  });
  el('#mktFilters').addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-cat]');
    if (!button) return;
    ui.cat = (button.dataset.cat ?? 'all') as Category | 'all';
    renderMarket(vm());
  });

  document.querySelectorAll<HTMLElement>('.lang button').forEach(button => {
    button.addEventListener('click', () => {
      const lang = button.dataset.lang;
      if (lang === 'zh' || lang === 'en') store.setLang(lang);
    });
  });

  // ===== 新功能事件绑定 =====
  el('#soSeg').addEventListener('click', event => {
    const btn = (event.target as HTMLElement).closest<HTMLElement>('[data-sostate]');
    if (btn) {
      ui.soState = (btn.dataset.sostate ?? 'all') as typeof ui.soState;
      renderSales(vm());
    }
  });
  el('#repSeg').addEventListener('click', event => {
    const btn = (event.target as HTMLElement).closest<HTMLElement>('[data-rep]');
    if (btn) {
      ui.repGranularity = (btn.dataset.rep ?? 'day') as typeof ui.repGranularity;
      renderReport(vm());
    }
  });
  el('#newSoBtn').addEventListener('click', openSalesOrderForm);
  el('#newCuBtn').addEventListener('click', () => openCustomerForm());

  // 销售单弹窗
  const closeSalesOrderForm = () => { el('#salesOrderMask').hidden = true; };
  el('#salesOrderClose').addEventListener('click', closeSalesOrderForm);
  el('#salesOrderCancel').addEventListener('click', closeSalesOrderForm);
  el('#salesOrderMask').addEventListener('click', event => {
    if (event.target === event.currentTarget) closeSalesOrderForm();
  });
  el<HTMLFormElement>('#salesOrderForm').addEventListener('submit', saveSalesOrder);
  select('#soSpiritInput').addEventListener('change', syncSalesOrderPrice);
  select('#soCustomerInput').addEventListener('change', syncSalesOrderDisplays);
  select('#soWarehouseInput').addEventListener('change', syncWarehouseChips);
  // 发货仓库的三个 chip 与下拉双向同步
  el('#soWarehouseChips').addEventListener('click', event => {
    const chip = (event.target as HTMLElement).closest<HTMLElement>('[data-so-wh]');
    if (!chip) return;
    select('#soWarehouseInput').value = chip.dataset.soWh ?? 'store';
    syncWarehouseChips();
    syncSalesOrderPrice();
  });
  // 搜索选品：不依赖原生下拉
  el('#soSpiritPickBtn').addEventListener('click', openSalesProductPicker);
  el('#recSpiritPickBtn').addEventListener('click', openRecordProductPicker);
  // 展示行整块可点：1500+ 项的原生下拉在手机上等于不可用
  el('#soSpiritDisplay').addEventListener('click', openSalesProductPicker);
  el('#soCustomerDisplay').addEventListener('click', openCustomerPicker);
  el('#recSpiritDisplay').addEventListener('click', openRecordProductPicker);
  el('#pickerClose').addEventListener('click', closePicker);
  input('#pickerSearch').addEventListener('input', () => renderPickerList());
  el('#pickerList').addEventListener('click', event => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-pick]');
    if (!row || !pickerState) return;
    const id = row.dataset.pick ?? '';
    const onPick = pickerState.onPick;
    closePicker();
    onPick(id);
  });

  // 客户弹窗
  el('#customerClose').addEventListener('click', closeCustomerForm);
  el('#customerCancel').addEventListener('click', closeCustomerForm);
  el('#customerMask').addEventListener('click', event => {
    if (event.target === event.currentTarget) closeCustomerForm();
  });
  el<HTMLFormElement>('#customerForm').addEventListener('submit', saveCustomer);

  // 安全库存阈值弹窗
  el('#thresholdClose').addEventListener('click', closeThresholdForm);
  el('#thresholdCancel').addEventListener('click', closeThresholdForm);
  el('#thresholdMask').addEventListener('click', event => {
    if (event.target === event.currentTarget) closeThresholdForm();
  });
  el<HTMLFormElement>('#thresholdForm').addEventListener('submit', saveThreshold);

  // 提货卡发放 / 兑换
  el('#issueGiftBtn').addEventListener('click', openGiftIssueForm);
  el('#redeemGiftBtn').addEventListener('click', openGiftRedeemForm);
  const closeGiftIssue = () => { el('#giftIssueMask').hidden = true; };
  el('#giftIssueClose').addEventListener('click', closeGiftIssue);
  el('#giftIssueCancel').addEventListener('click', closeGiftIssue);
  el('#giftIssueMask').addEventListener('click', event => {
    if (event.target === event.currentTarget) closeGiftIssue();
  });
  el<HTMLFormElement>('#giftIssueForm').addEventListener('submit', saveGiftIssue);
  const closeGiftRedeem = () => { el('#giftRedeemMask').hidden = true; };
  el('#giftRedeemClose').addEventListener('click', closeGiftRedeem);
  el('#giftRedeemCancel').addEventListener('click', closeGiftRedeem);
  el('#giftRedeemMask').addEventListener('click', event => {
    if (event.target === event.currentTarget) closeGiftRedeem();
  });
  el<HTMLFormElement>('#giftRedeemForm').addEventListener('submit', submitGiftRedeem);

  const closeClearanceSell = () => { el('#clearanceSellMask').hidden = true; };
  el('#clearanceSellClose').addEventListener('click', closeClearanceSell);
  el('#clearanceSellCancel').addEventListener('click', closeClearanceSell);
  el('#clearanceSellMask').addEventListener('click', event => {
    if (event.target === event.currentTarget) closeClearanceSell();
  });
  input('#clearanceSellBottles').addEventListener('input', updateClearanceSellHints);
  el<HTMLFormElement>('#clearanceSellForm').addEventListener('submit', submitClearanceSell);

  el('#compareClose').addEventListener('click', () => { el('#compareMask').hidden = true; });
  el('#compareMask').addEventListener('click', event => {
    if (event.target === event.currentTarget) el('#compareMask').hidden = true;
  });

  el('#recType').addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-rt]');
    if (!button) return;
    ui.recordType = (button.dataset.rt ?? 'in') as RecType;
    syncRecord(false);
  });
  ['recSpirit', 'recWh', 'recTo', 'recCase', 'recBottle', 'recPrice'].forEach(id => {
    input(`#${id}`).addEventListener('input', () => syncRecord(false));
    input(`#${id}`).addEventListener('change', () => syncRecord(false));
  });
  // 酒品下拉里选中「新建商品」时直接打开新建表单
  select('#recSpirit').addEventListener('change', () => {
    if (select('#recSpirit').value === NEW_PRODUCT_VALUE) openProductForm();
  });
  el('#recSubmit').addEventListener('click', () => submitRecord());
  el('#confirmOk').addEventListener('click', () => {
    const action = confirmAction;
    closeConfirm();
    action?.();
  });
  el('#confirmCancel').addEventListener('click', closeConfirm);
  el('#confirmClose').addEventListener('click', closeConfirm);
  el('#confirmMask').addEventListener('click', event => {
    if (event.target === event.currentTarget) closeConfirm();
  });
  el('#newProductBtn').addEventListener('click', openProductForm);
  el('#productClose').addEventListener('click', closeProductForm);
  el('#productCancel').addEventListener('click', closeProductForm);
  el<HTMLFormElement>('#productForm').addEventListener('submit', saveRecordProduct);
  el('#productMask').addEventListener('click', event => {
    if (event.target === event.currentTarget) closeProductForm();
  });

  el('#sideAlerts').addEventListener('click', () => setView('alert'));
  el('#sideNav').addEventListener('click', event => {
    const item = (event.target as HTMLElement).closest<HTMLElement>('[data-nav]');
    if (!item) return;
    ui.nav = item.dataset.nav ?? 'all';
    ui.filter = 'all';
    setView('stock');
    renderAll();
  });
  el('#sideFav').addEventListener('click', event => {
    const item = (event.target as HTMLElement).closest<HTMLElement>('[data-fav]');
    if (item?.dataset.fav) openDetail(item.dataset.fav);
  });
  // 政策点击展开/收起
  el('#policyList').addEventListener('click', event => {
    const item = (event.target as HTMLElement).closest<HTMLElement>('[data-policy]');
    if (!item) return;
    const detail = item.querySelector<HTMLElement>('.policy-detail');
    if (detail) detail.hidden = !detail.hidden;
  });

  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (el('#alertModal').classList.contains('on')) return;
    if (!el('#confirmMask').hidden) {
      closeConfirm();
      return;
    }
    if (!el('#productMask').hidden) {
      closeProductForm();
      return;
    }
    closeAll();
  });

  // 回车提交：移动端键盘「前往/Go」与桌面回车都能提交当前浮层的主操作
  document.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.isComposing) return;
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target.tagName === 'TEXTAREA' || target.closest('[contenteditable="true"]')) return;
    // 表单内交给浏览器原生提交，避免同一次回车提交两遍
    if (target.closest('form')) return;
    // 二次确认弹窗打开时，回车等同于点「确认」
    if (!el('#confirmMask').hidden) {
      event.preventDefault();
      el<HTMLButtonElement>('#confirmOk').click();
      return;
    }
    const recordSheet = document.querySelector<HTMLElement>('#recordSheet.on');
    if (recordSheet && recordSheet.contains(target)) {
      event.preventDefault();
      el<HTMLButtonElement>('#recSubmit').click();
      return;
    }
    const alertModal = el('#alertModal');
    if (alertModal.classList.contains('on')) {
      const primary = alertModal.querySelector<HTMLButtonElement>('.m-act .primary');
      if (primary) {
        event.preventDefault();
        primary.click();
      }
    }
  });

  el('#deskTools').addEventListener('click', event => {
    const target = event.target as HTMLElement;
    const model = vm();
    if (target.id === 'helpBtn') {
      showToast(t(model, 'thBasis'));
    } else if (target.dataset.i18n === 'importBtn') {
      openImportDialog();
    } else if (target.dataset.i18n === 'backupBtn') {
      openBackupDialog();
    } else if (target.dataset.i18n === 'exportBtn') {
      openExportDialog();
    }
  });

  // ===== 批量导入 =====
  interface ImportRow {
    rowNumber: number;
    name: string;
    brand: string;
    category: Category;
    spec: string;
    bottlesPerCase: number;
    safetyStockBottles: number;
    referencePriceFen: number;
    stock: { store: number; warehouse: number; transit: number; consignment: number };
    status: 'ok' | 'dup' | 'err' | 'merge' | 'ambiguous';
    error?: string;
    product?: Product;
    /** 与库存商品的匹配方式：条码 / 名称+规格完全一致 / 仅名称相同 */
    matchKind?: 'barcode' | 'exact' | 'name';
    /** 仅名称相同时的候选商品 id，供用户选择合并目标 */
    candidates?: string[];
    /** 仅名称相同时的逐行处理：'new' 按新商品导入，其它值为合并目标商品 id */
    mergeTarget?: string;
    /** 与库存中已有商品同名同规格时记录其 id，供“合并库存”使用 */
    existingProductId?: string;
    /** 文件内重复的行不参与合并 */
    fileDuplicate?: boolean;
    parseError?: string;
  }
  let importParsedRows: ImportRow[] = [];
  let importDuplicateMode: 'skip' | 'merge' = 'skip';
  let importFileName = '';

  /** 同名商品处理方式：跳过 / 合并到现有商品库存 */
  function applyImportDuplicateMode(): void {
    const model = vm();
    for (const row of importParsedRows) {
      if (row.parseError) {
        row.status = 'err';
        row.error = row.parseError;
        continue;
      }
      if (row.fileDuplicate) {
        row.status = 'dup';
        row.error = model.lang === 'zh' ? '文件内重复酒品' : 'Duplicate in file';
        continue;
      }
      if (row.existingProductId) {
        const byBarcode = row.matchKind === 'barcode';
        if (importDuplicateMode === 'merge') {
          row.status = 'merge';
          row.error = model.lang === 'zh'
            ? (byBarcode ? '条码相同，合并库存' : '同名同规格，合并库存')
            : (byBarcode ? 'Same barcode, merge stock' : 'Same name and spec, merge stock');
        } else {
          row.status = 'dup';
          row.error = model.lang === 'zh'
            ? (byBarcode ? '库存中已有相同条码' : '库存中已存在同款酒品')
            : (byBarcode ? 'Barcode already exists' : 'Product already exists');
        }
        continue;
      }
      if (row.matchKind === 'name') {
        if (row.mergeTarget === 'new') {
          row.status = 'ok';
          row.error = model.lang === 'zh' ? '同名不同规格，按新商品导入' : 'Same name, different spec: new product';
          continue;
        }
        if (row.mergeTarget) {
          row.existingProductId = row.mergeTarget;
          row.status = 'merge';
          row.error = model.lang === 'zh' ? '同名不同规格，合并到所选商品' : 'Same name, different spec: merged';
          continue;
        }
        row.status = 'ambiguous';
        row.error = model.lang === 'zh'
          ? '同名不同规格，请选择合并目标或确认新建'
          : 'Same name, different spec: choose merge target or new';
        continue;
      }
      row.status = 'ok';
      row.error = undefined;
    }
  }

  function openImportDialog(): void {
    el('#importMask').hidden = false;
    el('#importPreviewStep').hidden = true;
    (el('#importFileInput') as HTMLInputElement).value = '';
    importParsedRows = [];
    importDuplicateMode = 'skip';
    importFileName = '';
  }

  function closeImportDialog(): void {
    el('#importMask').hidden = true;
  }

  el('#importClose').addEventListener('click', closeImportDialog);
  el('#importCancelBtn').addEventListener('click', closeImportDialog);

  el('#importTemplateBtn').addEventListener('click', () => {
    const model = vm();
    const header = '酒品名称,品牌,品类(白酒/红酒/洋酒/啤酒),规格,条码,每件瓶数,安全库存(瓶),参考售价(元),门店库存(瓶),仓库库存(瓶),在途库存(瓶),寄售库存(瓶)';
    const sample = '茅台飞天53度500ml,茅台,白酒,500ml · 53%vol,6901234567890,6,12,1499,24,48,0,0';
    downloadCsv(
      model.lang === 'zh' ? '醇藏库存导入模板.csv' : 'chuncang_import_template.csv',
      [header.split(','), sample.split(',')]
    );
    showToast(model.lang === 'zh' ? '模板已下载' : 'Template downloaded');
  });

  el('#importFileInput').addEventListener('change', (event) => {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    importFileName = file.name;
    const reader = new FileReader();
    reader.onload = () => {
      const text = reader.result as string;
      parseImportCsv(text);
    };
    reader.readAsText(file, 'UTF-8');
  });

  /** 支持引号与转义引号的 CSV 解析 */
  function parseCsvTable(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let quoted = false;
    const source = text.replace(/^\uFEFF/, '');
    for (let i = 0; i < source.length; i++) {
      const char = source[i]!;
      if (quoted) {
        if (char === '"') {
          if (source[i + 1] === '"') {
            cell += '"';
            i++;
          } else {
            quoted = false;
          }
        } else {
          cell += char;
        }
        continue;
      }
      if (char === '"') { quoted = true; continue; }
      if (char === ',') { row.push(cell); cell = ''; continue; }
      if (char === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; continue; }
      if (char === '\r') continue;
      cell += char;
    }
    if (cell !== '' || row.length > 0) {
      row.push(cell);
      rows.push(row);
    }
    return rows.filter(items => items.some(item => item.trim() !== ''));
  }

  const MAX_IMPORT_QUANTITY = 1_000_000;

  function parseIntCell(raw: string, label: string, errors: string[], model: ViewModel): number {
    const value = raw.trim();
    if (value === '') return 0;
    if (!/^\d+$/.test(value)) {
      errors.push(`${label}${model.lang === 'zh' ? '必须是非负整数，当前为“' + value + '”' : ' must be a non-negative integer'}`);
      return 0;
    }
    const parsed = Number(value);
    if (parsed > MAX_IMPORT_QUANTITY) {
      errors.push(model.lang === 'zh'
        ? `${label}数量异常（${value} 超过 ${MAX_IMPORT_QUANTITY}），请检查`
        : `${label} is abnormally large (${value})`);
      return parsed;
    }
    return parsed;
  }

  function parseImportCsv(text: string): void {
    const model = vm();
    const table = parseCsvTable(text);
    if (table.length < 2) {
      showToast(model.lang === 'zh' ? '文件为空或格式不正确' : 'File is empty or invalid');
      return;
    }
    const header = (table[0] ?? []).map(item => item.trim());
    const nameIdx = header.findIndex(item => /名称|name/i.test(item));
    const brandIdx = header.findIndex(item => /品牌|brand/i.test(item));
    const catIdx = header.findIndex(item => /品类|category|cat/i.test(item));
    const specIdx = header.findIndex(item => /规格|spec/i.test(item));
    const barcodeIdx = header.findIndex(item => /条码|barcode|ean|upc/i.test(item));
    const bpcIdx = header.findIndex(item => /每件瓶数|bottles.*case|bpc/i.test(item));
    const safetyIdx = header.findIndex(item => /安全库存|safety/i.test(item));
    const priceIdx = header.findIndex(item => /售价|price/i.test(item));
    const storeIdx = header.findIndex(item => /门店|store/i.test(item));
    const whIdx = header.findIndex(item => /仓库|warehouse/i.test(item));
    const transitIdx = header.findIndex(item => /在途|transit/i.test(item));
    const consignIdx = header.findIndex(item => /寄售|consign/i.test(item));

    if (nameIdx === -1) {
      showToast(model.lang === 'zh' ? '缺少“酒品名称”列，未导入任何数据' : 'Missing "name" column; nothing imported');
      return;
    }
    if (bpcIdx === -1) {
      showToast(model.lang === 'zh' ? '缺少“每件瓶数”列，未导入任何数据' : 'Missing "bottles per case" column; nothing imported');
      return;
    }

    const catMap: Record<string, Category> = {
      '白酒': 'baijiu', '红酒': 'wine', '葡萄酒': 'wine', '洋酒': 'whisky', '威士忌': 'whisky', '啤酒': 'beer',
      baijiu: 'baijiu', wine: 'wine', whisky: 'whisky', beer: 'beer'
    };
    // 查重优先级：条码 > 名称；规格文字不再作为唯一判定依据
    const norm = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, '');
    const byBarcode = new Map<string, Product>();
    const byName = new Map<string, Product[]>();
    for (const product of model.products) {
      if (product.barcode && product.barcode.trim()) byBarcode.set(norm(product.barcode), product);
      for (const candidateName of [product.nameZh, product.nameEn]) {
        const key = norm(candidateName ?? '');
        if (!key) continue;
        const list = byName.get(key) ?? [];
        if (!list.some(item => item.id === product.id)) list.push(product);
        byName.set(key, list);
      }
    }
    const fileKeys = new Set<string>();

    importParsedRows = [];
    for (let i = 1; i < table.length; i++) {
      const cols = table[i] ?? [];
      const cell = (index: number): string => (index >= 0 ? (cols[index] ?? '').trim() : '');
      const errors: string[] = [];

      const name = cell(nameIdx);
      if (!name) errors.push(model.lang === 'zh' ? '名称为空' : 'Name is empty');

      const bpcRaw = cell(bpcIdx);
      let bottlesPerCase = 0;
      if (bpcRaw === '') {
        errors.push(model.lang === 'zh' ? '每件瓶数为空' : 'Bottles per case is empty');
      } else if (!/^\d+$/.test(bpcRaw) || Number(bpcRaw) < 1) {
        errors.push(model.lang === 'zh' ? `每件瓶数必须是大于 0 的整数，当前为“${bpcRaw}”` : 'Bottles per case must be a positive integer');
      } else {
        bottlesPerCase = Number(bpcRaw);
      }

      const catRaw = cell(catIdx);
      const category = catMap[catRaw.toLowerCase()];
      if (!category) {
        errors.push(model.lang === 'zh' ? `品类无法识别，当前为“${catRaw || '空'}”，应填白酒/红酒/洋酒/啤酒` : 'Unknown category');
      }

      const priceRaw = cell(priceIdx);
      let referencePriceFen = 0;
      if (priceRaw === '') {
        errors.push(model.lang === 'zh' ? '参考售价为空' : 'Reference price is empty');
      } else {
        const price = Number(priceRaw);
        if (!Number.isFinite(price) || price < 0) {
          errors.push(model.lang === 'zh' ? `参考售价格式错误，当前为“${priceRaw}”` : 'Invalid reference price');
        } else {
          referencePriceFen = Math.round(price * 100);
        }
      }

      const safetyStockBottles = parseIntCell(cell(safetyIdx), model.lang === 'zh' ? '安全库存' : 'Safety stock', errors, model);
      const stock = {
        store: parseIntCell(cell(storeIdx), model.lang === 'zh' ? '门店库存' : 'Store stock', errors, model),
        warehouse: parseIntCell(cell(whIdx), model.lang === 'zh' ? '仓库库存' : 'Warehouse stock', errors, model),
        transit: parseIntCell(cell(transitIdx), model.lang === 'zh' ? '在途库存' : 'Transit stock', errors, model),
        consignment: parseIntCell(cell(consignIdx), model.lang === 'zh' ? '寄售库存' : 'Consignment stock', errors, model)
      };

      const spec = cell(specIdx);
      const barcodeValue = cell(barcodeIdx);
      const nameKey = norm(name);
      const specKey = norm(spec);
      const fileKey = barcodeValue ? `bc:${norm(barcodeValue)}` : `nm:${nameKey}|${specKey}`;
      const fileDuplicate = fileKeys.has(fileKey);
      fileKeys.add(fileKey);

      const barcodeHit = barcodeValue ? byBarcode.get(norm(barcodeValue)) : undefined;
      const nameHits = nameKey ? (byName.get(nameKey) ?? []) : [];
      const exactHit = barcodeHit ?? nameHits.find(product => norm(product.spec ?? '') === specKey);
      const matchKind: ImportRow['matchKind'] = barcodeHit ? 'barcode' : exactHit ? 'exact' : nameHits.length > 0 ? 'name' : undefined;
      const candidates = matchKind === 'name' ? nameHits.map(product => product.id) : [];

      const product: Product | undefined = errors.length > 0 ? undefined : {
        id: `import_${Date.now()}_${i}`,
        nameZh: name,
        nameEn: name,
        category: category ?? 'baijiu',
        bottlesPerCase,
        referencePriceFen,
        safetyStockBottles,
        ...(cell(brandIdx) ? { brandZh: cell(brandIdx), brandEn: cell(brandIdx) } : {}),
        ...(spec ? { spec } : {}),
        ...(cell(barcodeIdx) ? { barcode: cell(barcodeIdx) } : {})
      };

      importParsedRows.push({
        rowNumber: i + 1,
        name,
        brand: cell(brandIdx),
        category: category ?? 'baijiu',
        spec,
        bottlesPerCase,
        safetyStockBottles,
        referencePriceFen,
        stock,
        status: errors.length > 0 ? 'err' : 'ok',
        ...(errors.length > 0 ? { parseError: errors.join('；') } : {}),
        ...(fileDuplicate ? { fileDuplicate: true } : {}),
        ...(matchKind ? { matchKind } : {}),
        ...(candidates.length > 0 ? { candidates } : {}),
        ...(exactHit && !fileDuplicate ? { existingProductId: exactHit.id } : {}),
        ...(product ? { product } : {})
      });
    }

    applyImportDuplicateMode();
    renderImportPreview();
  }

  function renderImportPreview(): void {
    const model = vm();
    const zh = model.lang === 'zh';
    const okCount = importParsedRows.filter(row => row.status === 'ok').length;
    const mergeCount = importParsedRows.filter(row => row.status === 'merge').length;
    const dupCount = importParsedRows.filter(row => row.status === 'dup').length;
    const errCount = importParsedRows.filter(row => row.status === 'err').length;
    const ambiguousCount = importParsedRows.filter(row => row.status === 'ambiguous').length;
    const exactMatchCount = importParsedRows.filter(row => row.matchKind === 'barcode' || row.matchKind === 'exact').length;
    const blocked = dupCount + errCount + ambiguousCount > 0;
    const importable = okCount + mergeCount;

    const modeSelect = exactMatchCount === 0 ? '' : `<div style="margin-bottom:8px;display:flex;align-items:center;gap:8px;font-size:12px">
      <span>${zh ? `与库存同名/同条码（${exactMatchCount} 条）：` : `Matched in stock (${exactMatchCount}):`}</span>
      <select id="importDuplicateMode" style="font-size:12px;padding:2px 6px">
        <option value="skip"${importDuplicateMode === 'skip' ? ' selected' : ''}>${zh ? '跳过，不导入该行' : 'Skip these rows'}</option>
        <option value="merge"${importDuplicateMode === 'merge' ? ' selected' : ''}>${zh ? '合并到现有商品库存' : 'Merge into existing stock'}</option>
      </select>
    </div>`;

    const bulkNew = ambiguousCount === 0 ? '' : `<button class="btn-ghost sm" id="importBulkNew" style="font-size:11px;margin-left:8px">${zh ? `全部按新商品导入（${ambiguousCount} 条）` : `Import all as new (${ambiguousCount})`}</button>`;

    const summary = `<div style="margin-bottom:8px;font-size:12px">
      <span style="color:#4ea87a">✓ ${okCount} ${zh ? '条新建' : 'new'}</span> ·
      <span style="color:#b8862f">⚠ ${mergeCount} ${zh ? '条合并' : 'merge'}</span> ·
      <span style="color:#b8862f">⚠ ${dupCount} ${zh ? '条重复' : 'duplicates'}</span> ·
      <span style="color:#e15a4b">✗ ${errCount} ${zh ? '条错误' : 'errors'}</span>
      ${ambiguousCount > 0 ? `· <span style="color:#b8862f">? ${ambiguousCount} ${zh ? '条同名待确认' : 'same-name pending'}</span>${bulkNew}` : ''}
    </div>` + modeSelect + (blocked
      ? `<div style="margin-bottom:8px;font-size:12px;color:#e15a4b">${zh
          ? (ambiguousCount > 0
              ? `有 ${ambiguousCount} 条酒品与库存同名但规格不同：请在下表逐行选择“合并到哪条”或“按新商品导入”，否则不会导入任何数据。`
              : dupCount > 0 && importDuplicateMode === 'skip'
                ? '存在错误或重复行，本次不会导入任何数据。可将同名商品改为“合并到现有商品库存”，或修正后重新选择文件。'
                : '存在错误行，本次不会导入任何数据。请修正后重新选择文件。')
          : 'Errors, duplicates or unresolved same-name rows found; nothing will be imported.'}</div>`
      : '');

    const rows = importParsedRows.slice(0, 20).map(row => {
      const cls = row.status === 'err' ? 'err' : row.status === 'dup' ? 'dup' : row.status === 'ambiguous' ? 'dup' : 'ok';
      const total = row.stock.store + row.stock.warehouse + row.stock.transit + row.stock.consignment;
      const statusCell = row.status === 'ambiguous'
        ? `<select class="import-row-target" data-row="${row.rowNumber}" style="font-size:11px;padding:1px 4px">
            <option value="">${zh ? '请选择…' : 'Choose…'}</option>
            <option value="new"${row.mergeTarget === 'new' ? ' selected' : ''}>${zh ? '按新商品导入' : 'Import as new'}</option>
            ${(row.candidates ?? []).map(id => {
              const candidate = productById(model, id);
              if (!candidate) return '';
              const label = `${candidate.nameZh}${candidate.spec ? ` · ${candidate.spec}` : ''}`;
              return `<option value="${id}"${row.mergeTarget === id ? ' selected' : ''}>${zh ? '合并到 ' : 'Merge into '}${esc(label)}</option>`;
            }).join('')}
          </select>`
        : esc(row.error ?? '✓');
      return `<tr class="${cls}">
        <td>${row.rowNumber}</td>
        <td>${esc(row.name)}</td>
        <td>${esc(row.brand)}</td>
        <td>${esc(t(model, `cat${row.category.charAt(0).toUpperCase()}${row.category.slice(1)}`))}</td>
        <td class="r">${total}</td>
        <td>${statusCell}</td>
      </tr>`;
    }).join('');

    const more = importParsedRows.length > 20
      ? `<div class="dim" style="margin-top:4px;font-size:11px">${zh ? `... 共 ${importParsedRows.length} 行，仅显示前 20 行` : `... ${importParsedRows.length} rows, showing first 20`}</div>`
      : '';

    el('#importPreviewBody').innerHTML = summary + `<table class="import-preview-table">
      <thead><tr><th>${zh ? '行号' : 'Row'}</th><th>${zh ? '名称' : 'Name'}</th><th>${zh ? '品牌' : 'Brand'}</th><th>${zh ? '品类' : 'Category'}</th><th class="r">${zh ? '总库存' : 'Total Qty'}</th><th>${zh ? '状态' : 'Status'}</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>` + more;

    el('#importPreviewStep').hidden = false;
    el('#importExportErrors').hidden = !blocked;
    (el<HTMLButtonElement>('#importConfirmBtn')).disabled = blocked || importable === 0;

    const modeNode = document.querySelector<HTMLSelectElement>('#importDuplicateMode');
    if (modeNode) {
      modeNode.onchange = () => {
        importDuplicateMode = modeNode.value === 'merge' ? 'merge' : 'skip';
        applyImportDuplicateMode();
        renderImportPreview();
      };
    }
    el('#importPreviewBody').querySelectorAll<HTMLSelectElement>('.import-row-target').forEach(node => {
      node.onchange = () => {
        const rowNumber = Number(node.dataset.row);
        const row = importParsedRows.find(item => item.rowNumber === rowNumber);
        if (!row) return;
        row.mergeTarget = node.value === '' ? undefined : node.value;
        if (!row.mergeTarget) row.existingProductId = undefined;
        applyImportDuplicateMode();
        renderImportPreview();
      };
    });
    const bulkNewBtn = document.querySelector<HTMLButtonElement>('#importBulkNew');
    if (bulkNewBtn) {
      bulkNewBtn.onclick = () => {
        for (const row of importParsedRows) {
          if (row.status === 'ambiguous') row.mergeTarget = 'new';
        }
        applyImportDuplicateMode();
        renderImportPreview();
      };
    }
  }

  el('#importConfirmBtn').addEventListener('click', () => {
    const model = vm();
    const zh = model.lang === 'zh';
    if (importParsedRows.some(row => row.status === 'err' || row.status === 'dup' || row.status === 'ambiguous')) {
      showToast(zh ? '存在错误、重复或待确认的同名行，请先处理' : 'Fix errors, duplicates or pending same-name rows before importing');
      return;
    }
    const okRows = importParsedRows.filter(row => row.status === 'ok' && row.product);
    const mergeRows = importParsedRows.filter(row => row.status === 'merge' && row.existingProductId);
    if (okRows.length === 0 && mergeRows.length === 0) {
      showToast(zh ? '没有可导入的数据' : 'No valid data to import');
      return;
    }
    const products = okRows.flatMap(row => row.product ? [row.product] : []);
    if (products.length > 0) store.importProducts(products);

    const entryIds: string[] = [];
    const mergedProductIds: string[] = [];
    const now = Date.now();
    const pushIn = (product: Product, warehouse: WarehouseId, bottles: number, unitCostFen: number): void => {
      if (bottles <= 0) return;
      const result = receiveStock(store.inventory(), product, {
        warehouse,
        cases: 0,
        bottles,
        unitCostFen,
        note: zh ? '批量导入期初库存' : 'Imported opening stock'
      }, { now, nextId: () => store.nextId() });
      if (result.ok) {
        entryIds.push(...result.value.map(entry => entry.id));
        store.commit(result.value);
      }
    };

    for (const row of okRows) {
      if (!row.product) continue;
      pushIn(row.product, 'store', row.stock.store, row.product.referencePriceFen);
      pushIn(row.product, 'warehouse', row.stock.warehouse, row.product.referencePriceFen);
      pushIn(row.product, 'transit', row.stock.transit, row.product.referencePriceFen);
      pushIn(row.product, 'consignment', row.stock.consignment, row.product.referencePriceFen);
    }
    for (const row of mergeRows) {
      const existing = model.products.find(product => product.id === row.existingProductId);
      if (!existing) continue;
      mergedProductIds.push(existing.id);
      const avg = stockOf(model, existing.id).averageCostFen;
      const unitCost = avg > 0 ? avg : row.referencePriceFen;
      pushIn(existing, 'store', row.stock.store, unitCost);
      pushIn(existing, 'warehouse', row.stock.warehouse, unitCost);
      pushIn(existing, 'transit', row.stock.transit, unitCost);
      pushIn(existing, 'consignment', row.stock.consignment, unitCost);
    }

    const batch = store.addImportBatch({
      createdAt: now,
      fileName: importFileName || (zh ? '未命名文件' : 'unnamed file'),
      productIds: products.map(product => product.id),
      mergedProductIds,
      entryIds
    });
    const importedBottles = entryIds.reduce((sum, id) => {
      const entry = store.snapshot.entries.find(item => item.id === id);
      return sum + (entry?.bottlesDelta ?? 0);
    }, 0);
    addLog(
      zh ? '批量导入库存' : 'Import inventory',
      zh
        ? `${products.length} 款新建、${new Set(mergedProductIds).size} 款合并（批次 ${batch.id}）`
        : `${products.length} new, ${new Set(mergedProductIds).size} merged (batch ${batch.id})`,
      undefined,
      zh ? `${importedBottles} 瓶 · ${entryIds.length} 条入库流水` : `${importedBottles} bottles, ${entryIds.length} entries`
    );
    showToast(zh
      ? `已导入 ${products.length} 款新酒品、合并 ${new Set(mergedProductIds).size} 款，共 ${importedBottles} 瓶库存`
      : `Imported ${products.length} products, merged ${new Set(mergedProductIds).size}, ${importedBottles} bottles`);
    closeImportDialog();
    renderAll();
    renderBackupBatches();
  });

  el('#importExportErrors').addEventListener('click', () => {
    const model = vm();
    const errRows = importParsedRows.filter(row => row.status !== 'ok');
    const header = [
      model.lang === 'zh' ? '行号' : 'Row',
      model.lang === 'zh' ? '名称' : 'Name',
      model.lang === 'zh' ? '错误原因' : 'Reason'
    ];
    downloadCsv(
      model.lang === 'zh' ? '导入错误行.csv' : 'import_errors.csv',
      [header, ...errRows.map(row => [row.rowNumber, row.name, row.error ?? ''])]
    );
  });

  // ===== 数据备份与恢复 =====
  function downloadBlob(filename: string, content: string, type: string): void {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  function renderBackupBatches(): void {
    const model = vm();
    const zh = model.lang === 'zh';
    const batches = store.snapshot.importBatches;
    const list = document.querySelector<HTMLElement>('#backupBatchList');
    if (!list) return;
    if (batches.length === 0) {
      list.innerHTML = `<div class="dim" style="font-size:12px">${zh ? '暂无导入批次' : 'No import batches'}</div>`;
      return;
    }
    list.innerHTML = batches.map(batch => {
      const merged = new Set(batch.mergedProductIds).size;
      return `<div class="backup-batch">
        <div>
          <div style="font-size:12px">${esc(batch.fileName)}</div>
          <div class="dim" style="font-size:11px">${new Date(batch.createdAt).toLocaleString()} · ${batch.productIds.length} ${zh ? '款新建' : 'new'} · ${merged} ${zh ? '款合并' : 'merged'} · ${batch.entryIds.length} ${zh ? '条流水' : 'entries'}</div>
        </div>
        <button class="btn-danger sm" data-batch-rollback="${batch.id}">${zh ? '回滚' : 'Roll back'}</button>
      </div>`;
    }).join('');
    list.querySelectorAll<HTMLElement>('[data-batch-rollback]').forEach(btn => {
      btn.onclick = () => {
        const id = btn.dataset.batchRollback!;
        if (!confirm(zh
          ? '回滚该批次导入？将删除该批次导入的流水和新建商品，且不可撤销。'
          : 'Roll back this import batch? Entries and new products will be removed.')) return;
        try {
          store.rollbackImportBatch(id);
          addLog(zh ? '回滚导入批次' : 'Rollback import batch', id, undefined, zh ? '已删除该批次流水与新建商品' : 'entries and new products removed');
          showToast(zh ? '批次已回滚' : 'Batch rolled back');
        } catch (error) {
          const code = error instanceof Error ? error.message : '';
          if (code === 'BATCH_HAS_ACTIVITY') {
            showToast(zh
              ? '该批次的酒品已有后续出入库流水，不能回滚，请改用盘点调整'
              : 'Products from this batch have later activity and cannot be rolled back');
          } else {
            showToast(zh ? '回滚失败' : 'Rollback failed');
          }
        }
        renderBackupBatches();
        renderAll();
      };
    });
  }

  function openBackupDialog(): void {
    const model = vm();
    el('#backupMask').hidden = false;
    const status = document.querySelector<HTMLElement>('#backupRestoreStatus');
    if (status) status.textContent = model.lang === 'zh' ? '未选择文件' : 'No file selected';
    (el('#backupCorruptSection')).hidden = !corruptBackupKey;
    renderBackupBatches();
    refreshCloudPanel();
  }

  function closeBackupDialog(): void {
    el('#backupMask').hidden = true;
  }

  el('#backupClose').addEventListener('click', closeBackupDialog);

  // ===== 导出库存表：范围 + 余额为 0 的显示方式 =====
  function closeExportDialog(): void {
    el('#exportMask').hidden = true;
  }

  el('#exportClose').addEventListener('click', closeExportDialog);
  el('#exportCancel').addEventListener('click', closeExportDialog);
  el('#exportScopeChips').addEventListener('click', event => {
    const chip = (event.target as HTMLElement).closest<HTMLElement>('[data-exp-scope]');
    if (!chip) return;
    ui.exportScope = chip.dataset.expScope === 'filtered' ? 'filtered' : 'all';
    renderExportDialog();
  });
  el('#exportZeroChips').addEventListener('click', event => {
    const chip = (event.target as HTMLElement).closest<HTMLElement>('[data-exp-zero]');
    if (!chip) return;
    ui.exportZero = chip.dataset.expZero === 'show' ? 'show' : 'hide';
    renderExportDialog();
  });
  el('#exportConfirm').addEventListener('click', () => {
    const model = vm();
    const list = exportCandidates();
    if (list.length === 0) {
      showToast(model.lang === 'zh' ? '当前设置没有可导出的酒品' : 'No rows to export');
      return;
    }
    exportStockCsv(list);
    el('#exportMask').hidden = true;
    showToast(`${t(model, 'exportDone')} · ${list.length}`);
  });

  el('#backupExportBtn').addEventListener('click', () => {
    const model = vm();
    const payload = {
      app: 'chuncang',
      version: 1,
      exportedAt: Date.now(),
      state: store.snapshot,
      logs: getLogs(),
      theme: localStorage.getItem('chuncang-theme') ?? 'dark'
    };
    const stamp = msToDate(Date.now());
    downloadBlob(
      model.lang === 'zh' ? `醇藏全量备份-${stamp}.json` : `chuncang-backup-${stamp}.json`,
      JSON.stringify(payload, null, 2),
      'application/json'
    );
    showToast(model.lang === 'zh' ? '备份文件已下载' : 'Backup downloaded');
  });

  el('#backupFileInput').addEventListener('change', (event) => {
    const model = vm();
    const zh = model.lang === 'zh';
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const status = document.querySelector<HTMLElement>('#backupRestoreStatus');
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result ?? ''));
        const state = parsed?.state ?? parsed;
        store.restoreBackup(state);
        hideCorruptBar();
        if (Array.isArray(parsed?.logs)) {
          localStorage.setItem('chuncang-logs', JSON.stringify(parsed.logs.slice(0, 200)));
        }
        if (parsed?.theme === 'light' || parsed?.theme === 'dark') {
          localStorage.setItem('chuncang-theme', parsed.theme);
          document.documentElement.setAttribute('data-theme', parsed.theme);
        }
        cachedSeries = null;
        addLog(zh ? '从备份恢复数据' : 'Restore from backup', file.name, undefined, zh ? '已覆盖全部业务数据' : 'all business data replaced');
        if (status) status.textContent = zh ? `已恢复：${file.name}` : `Restored: ${file.name}`;
        showToast(zh ? '备份已恢复' : 'Backup restored');
        renderAll();
        renderBackupBatches();
      } catch (error) {
        const code = error instanceof Error ? error.message : '';
        const message = code === 'INVALID_BACKUP'
          ? (zh ? '文件不是有效的醇藏备份，未修改任何数据' : 'Not a valid Chuncang backup; nothing changed')
          : (zh ? '备份文件解析失败，未修改任何数据' : 'Failed to parse backup; nothing changed');
        if (status) status.textContent = message;
        showToast(message);
      } finally {
        (event.target as HTMLInputElement).value = '';
      }
    };
    reader.readAsText(file, 'UTF-8');
  });

  el('#backupCorruptBtn').addEventListener('click', () => {
    const model = vm();
    if (!corruptBackupKey) return;
    const raw = localStorage.getItem(corruptBackupKey);
    if (!raw) {
      showToast(model.lang === 'zh' ? '未找到损坏数据备份' : 'No corrupted backup found');
      return;
    }
    downloadBlob(`chuncang-corrupt-${msToDate(Date.now())}.json`, raw, 'application/json');
  });

  el('#backupResetBtn').addEventListener('click', () => {
    const model = vm();
    if (!confirm(model.lang === 'zh'
      ? '重置为演示数据？当前库存、订单和客户都会被演示数据替换，建议先导出备份。'
      : 'Reset to demo data? Current data will be replaced.')) return;
    store.resetAll();
    cachedSeries = null;
    ui.compare = [];
    ui.selected = null;
    addLog(model.lang === 'zh' ? '重置为演示数据' : 'Reset demo data', '-', undefined, '-');
    showToast(model.lang === 'zh' ? '已重置为演示数据' : 'Demo data reset');
    renderAll();
    renderBackupBatches();
  });

  // ===== 云端同步（Supabase）=====
  const cloudStorage = browserStorage();
  let cloudConfig: CloudConfig | null = loadConfig(cloudStorage);
  let cloudSession: CloudSession | null = loadSession(cloudStorage);
  let cloudBusy = false;

  // 上次登录过云端：角色以服务端账号为准，本机下拉框锁住
  if (cloudSession) {
    roleLocked = true;
    applyRole(cloudSession.profile.role);
    const roleSelect = document.querySelector<HTMLSelectElement>('#roleSelect');
    if (roleSelect) roleSelect.disabled = true;
  }

  function setCloudDisabled(selector: string, disabled: boolean): void {
    const node = document.querySelector<HTMLButtonElement>(selector);
    if (node) node.disabled = disabled;
  }

  function cloudErrorText(error: unknown): string {
    const zh = vm().lang === 'zh';
    const code = error instanceof CloudError ? error.code : '';
    const table: Record<string, [string, string]> = {
      INVALID_URL: ['项目地址无效，需要 https://xxxx.supabase.co 形式', 'Invalid project URL'],
      INVALID_KEY: ['anon key 无效，请在 Supabase 项目设置里复制 anon public key', 'Invalid anon key'],
      SERVICE_ROLE_KEY: ['不能填 service_role key，前端只能用 anon public key', 'Never use the service_role key in the browser'],
      NETWORK: ['网络请求失败，请检查网络或项目地址', 'Network request failed'],
      AUTH_FAILED: ['登录失败：邮箱或密码不正确', 'Sign-in failed: wrong email or password'],
      SESSION_EXPIRED: ['登录已过期，请重新登录', 'Session expired, sign in again'],
      NO_PROFILE: ['该账号还没有员工档案，请先在 Supabase 后台为它建立 profiles 记录', 'This account has no profiles row in Supabase'],
      VERSION_CONFLICT: ['云端数据已被更新，请先“从云端拉取”再上传', 'Cloud data changed — pull before uploading'],
      REMOTE_ERROR: ['云端拒绝了请求，请确认已执行 schema.sql 并开启对应权限', 'Cloud rejected the request — check schema.sql and RLS'],
      MALFORMED_RESPONSE: ['云端返回格式异常，请确认项目地址是 Supabase 项目', 'Unexpected response from cloud']
    };
    const entry = table[code];
    return entry ? (zh ? entry[0] : entry[1]) : (zh ? '操作失败，请稍后重试' : 'Operation failed');
  }

  function refreshCloudPanel(): void {
    const model = vm();
    const zh = model.lang === 'zh';
    const urlInput = document.querySelector<HTMLInputElement>('#cloudUrl');
    const keyInput = document.querySelector<HTMLInputElement>('#cloudKey');
    if (urlInput && !urlInput.value && cloudConfig) urlInput.value = cloudConfig.url;
    if (keyInput && !keyInput.value && cloudConfig) keyInput.value = cloudConfig.anonKey;
    const configNode = document.querySelector<HTMLElement>('#cloudConfigStatus');
    if (configNode) {
      configNode.textContent = cloudConfig
        ? (zh ? `已配置：${cloudConfig.url}` : `Configured: ${cloudConfig.url}`)
        : (zh ? '未配置：填写项目地址和 anon key 后点“保存配置”，否则无法同步' : 'Not configured: enter URL and anon key, then save');
    }
    const authNode = document.querySelector<HTMLElement>('#cloudAuthStatus');
    if (authNode) {
      authNode.textContent = cloudSession
        ? (zh
            ? `已登录：${cloudSession.profile.displayName || cloudSession.email} · ${roleText(model, cloudSession.profile.role)} · 门店 ${cloudSession.profile.storeId}`
            : `Signed in: ${cloudSession.profile.displayName || cloudSession.email} · ${roleText(model, cloudSession.profile.role)} · store ${cloudSession.profile.storeId}`)
        : (zh ? '未登录：本机数据仍只保存在这台设备的浏览器里' : 'Not signed in: data stays in this browser only');
    }
    const syncNode = document.querySelector<HTMLElement>('#cloudSyncStatus');
    if (syncNode) {
      const version = loadSyncedVersion(cloudStorage);
      syncNode.textContent = version === null
        ? (zh ? '尚未同步过' : 'Not synced yet')
        : (zh ? `本机记住的云端版本：v${version}` : `Known cloud version: v${version}`);
    }
    setCloudDisabled('#cloudSaveBtn', cloudBusy);
    setCloudDisabled('#cloudClearBtn', cloudBusy);
    setCloudDisabled('#cloudLoginBtn', cloudBusy || !cloudConfig);
    setCloudDisabled('#cloudLogoutBtn', cloudBusy || !cloudSession);
    setCloudDisabled('#cloudPushBtn', cloudBusy || !cloudConfig || !cloudSession);
    setCloudDisabled('#cloudPullBtn', cloudBusy || !cloudConfig || !cloudSession);
  }

  el('#cloudSaveBtn').addEventListener('click', () => {
    const zh = vm().lang === 'zh';
    const url = document.querySelector<HTMLInputElement>('#cloudUrl')?.value ?? '';
    const key = document.querySelector<HTMLInputElement>('#cloudKey')?.value ?? '';
    const checked = validateConfig(url, key);
    if (!checked.ok) {
      showToast(cloudErrorText(new CloudError(checked.problem)));
      return;
    }
    const changed = !cloudConfig || cloudConfig.url !== checked.config.url;
    cloudConfig = checked.config;
    saveConfig(cloudStorage, checked.config);
    if (changed) {
      cloudSession = null;
      clearSession(cloudStorage);
    }
    refreshCloudPanel();
    showToast(zh ? '云端配置已保存' : 'Cloud config saved');
  });

  el('#cloudClearBtn').addEventListener('click', () => {
    const zh = vm().lang === 'zh';
    if (!confirm(zh ? '清除本机保存的云端配置和登录状态？不会删除云端数据。' : 'Clear saved cloud config and session? Cloud data is untouched.')) return;
    clearConfig(cloudStorage);
    cloudConfig = null;
    cloudSession = null;
    roleLocked = false;
    const roleSelect = document.querySelector<HTMLSelectElement>('#roleSelect');
    if (roleSelect) roleSelect.disabled = false;
    const urlInput = document.querySelector<HTMLInputElement>('#cloudUrl');
    const keyInput = document.querySelector<HTMLInputElement>('#cloudKey');
    if (urlInput) urlInput.value = '';
    if (keyInput) keyInput.value = '';
    refreshCloudPanel();
    showToast(zh ? '已清除云端配置' : 'Cloud config cleared');
  });

  el('#cloudLoginBtn').addEventListener('click', async () => {
    const model = vm();
    const zh = model.lang === 'zh';
    if (!cloudConfig) {
      showToast(zh ? '请先保存项目地址和 anon key' : 'Save the project URL and anon key first');
      return;
    }
    const email = document.querySelector<HTMLInputElement>('#cloudEmail')?.value.trim() ?? '';
    const password = document.querySelector<HTMLInputElement>('#cloudPassword')?.value ?? '';
    if (!email || !password) {
      showToast(zh ? '请输入登录邮箱和密码' : 'Enter email and password');
      return;
    }
    cloudBusy = true;
    refreshCloudPanel();
    try {
      const session = await signIn(httpFetch, cloudConfig, email, password);
      cloudSession = session;
      saveSession(cloudStorage, session);
      currentRole = session.profile.role;
      roleLocked = true;
      localStorage.setItem('chuncang-role', session.profile.role);
      const roleSelect = document.querySelector<HTMLSelectElement>('#roleSelect');
      if (roleSelect) {
        roleSelect.value = session.profile.role;
        roleSelect.disabled = true;
      }
      const passwordInput = document.querySelector<HTMLInputElement>('#cloudPassword');
      if (passwordInput) passwordInput.value = '';
      addLog(zh ? '登录云端' : 'Cloud sign-in', email, undefined, session.profile.role);
      renderAll();
      showToast(zh
        ? `已登录：${session.profile.displayName || email}（${roleText(model, session.profile.role)}）`
        : `Signed in: ${session.profile.displayName || email} (${roleText(model, session.profile.role)})`);
    } catch (error) {
      showToast(cloudErrorText(error));
    } finally {
      cloudBusy = false;
      refreshCloudPanel();
    }
  });

  el('#cloudLogoutBtn').addEventListener('click', () => {
    const zh = vm().lang === 'zh';
    clearSession(cloudStorage);
    cloudSession = null;
    roleLocked = false;
    const roleSelect = document.querySelector<HTMLSelectElement>('#roleSelect');
    if (roleSelect) roleSelect.disabled = false;
    refreshCloudPanel();
    showToast(zh ? '已退出云端登录' : 'Signed out');
  });

  el('#cloudPushBtn').addEventListener('click', async () => {
    const zh = vm().lang === 'zh';
    if (!cloudConfig || !cloudSession) {
      showToast(zh ? '请先保存配置并登录' : 'Save config and sign in first');
      return;
    }
    if (!confirm(zh
      ? '用本机数据覆盖云端该门店的数据？其他设备还没上传的改动会丢失。'
      : 'Overwrite the cloud copy with local data? Unsynced changes from other devices will be lost.')) return;
    cloudBusy = true;
    refreshCloudPanel();
    try {
      const session = await ensureSession(httpFetch, cloudConfig, cloudSession);
      cloudSession = session;
      saveSession(cloudStorage, session);
      const base = loadSyncedVersion(cloudStorage) ?? 0;
      const result = await pushState(httpFetch, cloudConfig, session, session.profile.storeId, store.snapshot, base);
      saveSyncedVersion(cloudStorage, result.version);
      await writeAudit(httpFetch, cloudConfig, session, session.profile.storeId, 'push', `v${result.version} · ${store.snapshot.products.length} products`);
      addLog(zh ? '上传云端数据' : 'Cloud upload', `v${result.version}`, undefined,
        zh ? `${store.snapshot.products.length} 款酒品 · ${store.snapshot.entries.length} 条流水` : `${store.snapshot.products.length} products`);
      showToast(zh ? `已上传，云端版本 v${result.version}` : `Uploaded, cloud version v${result.version}`);
    } catch (error) {
      showToast(cloudErrorText(error));
      if (error instanceof CloudError && error.code === 'SESSION_EXPIRED') {
        cloudSession = null;
        clearSession(cloudStorage);
      }
    } finally {
      cloudBusy = false;
      refreshCloudPanel();
    }
  });

  el('#cloudPullBtn').addEventListener('click', async () => {
    const zh = vm().lang === 'zh';
    if (!cloudConfig || !cloudSession) {
      showToast(zh ? '请先保存配置并登录' : 'Save config and sign in first');
      return;
    }
    if (!confirm(zh
      ? '拉取云端数据会覆盖本机当前全部业务数据，建议先导出本机备份。继续？'
      : 'Pulling overwrites all local business data. Export a local backup first. Continue?')) return;
    cloudBusy = true;
    refreshCloudPanel();
    try {
      const session = await ensureSession(httpFetch, cloudConfig, cloudSession);
      cloudSession = session;
      saveSession(cloudStorage, session);
      const remote = await pullState(httpFetch, cloudConfig, session, session.profile.storeId);
      if (!remote) {
        showToast(zh ? '云端还没有数据，请先用“上传本机数据”' : 'Cloud is empty — upload local data first');
        return;
      }
      store.restoreBackup(remote.state);
      hideCorruptBar();
      cachedSeries = null;
      ui.compare = [];
      ui.selected = null;
      saveSyncedVersion(cloudStorage, remote.version);
      addLog(zh ? '从云端拉取数据' : 'Cloud pull', `v${remote.version}`, undefined,
        zh ? '已覆盖本机业务数据' : 'local data replaced');
      renderAll();
      renderBackupBatches();
      showToast(zh ? `已从云端拉取，版本 v${remote.version}` : `Pulled cloud version v${remote.version}`);
    } catch (error) {
      showToast(cloudErrorText(error));
      if (error instanceof CloudError && error.code === 'SESSION_EXPIRED') {
        cloudSession = null;
        clearSession(cloudStorage);
      }
    } finally {
      cloudBusy = false;
      refreshCloudPanel();
    }
  });

  // ===== 扫码功能 =====
  let scanMode: 'in' | 'out' | 'transfer' | 'stocktake' = 'in';
  let scanStream: MediaStream | null = null;

  el('#scanBtn').addEventListener('click', async () => {
    el('#scanMask').hidden = false;
    el('#scanResult').innerHTML = '';
    (el('#scanInput') as HTMLInputElement).value = '';
    // 尝试调用摄像头
    try {
      scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      const video = document.createElement('video');
      video.srcObject = scanStream;
      video.autoplay = true;
      video.playsInline = true;
      video.style.cssText = 'width:100%;max-height:200px;border-radius:4px;margin-bottom:10px;';
      const container = el('#scanResult');
      container.innerHTML = '';
      container.appendChild(video);
      const hint = document.createElement('div');
      hint.style.cssText = 'font-size:12px;color:var(--dim);margin-top:8px;text-align:center;';
      hint.textContent = vm().lang === 'zh' ? '对准条码自动识别，或手动输入' : 'Point at barcode or type manually';
      container.appendChild(hint);
      // 尝试使用 BarcodeDetector
      if ('BarcodeDetector' in window) {
        const detector = new (window as any).BarcodeDetector({ formats: ['ean_13', 'ean_8', 'code_128', 'qr_code'] });
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d')!;
        const detect = async () => {
          if (video.readyState !== video.HAVE_ENOUGH_DATA) {
            requestAnimationFrame(detect);
            return;
          }
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          ctx.drawImage(video, 0, 0);
          try {
            const barcodes = await detector.detect(canvas);
            if (barcodes.length > 0) {
              const code = barcodes[0].rawValue;
              (el('#scanInput') as HTMLInputElement).value = code;
              handleScanResult(code);
              return;
            }
          } catch {}
          requestAnimationFrame(detect);
        };
        detect();
      }
    } catch (e) {
      el('#scanResult').innerHTML = `<div style="font-size:12px;color:var(--dim);text-align:center;padding:20px">${vm().lang === 'zh' ? '摄像头不可用，请手动输入条码' : 'Camera unavailable, type barcode manually'}</div>`;
      (el('#scanInput') as HTMLInputElement).focus();
    }
  });

  function stopScan(): void {
    if (scanStream) {
      scanStream.getTracks().forEach(t => t.stop());
      scanStream = null;
    }
  }

  el('#scanClose').addEventListener('click', () => {
    stopScan();
    el('#scanMask').hidden = true;
  });

  function handleScanResult(barcode: string): void {
    const model = vm();
    // 优先精确匹配条码，其次内部编号、名称、规格
    const product = model.products.find(p => p.barcode === barcode)
      ?? model.products.find(p =>
        p.id.includes(barcode) || p.nameZh.includes(barcode) || p.spec?.includes(barcode)
      );
    if (!product) {
      el('#scanResult').innerHTML = `<div style="color:#e15a4b;font-size:12px;padding:10px">${model.lang === 'zh' ? '未识别到酒品: ' + barcode : 'Product not found: ' + barcode}</div>`;
      return;
    }
    const stock = stockOf(model, product.id);
    el('#scanResult').innerHTML = `<div class="scan-result-card">
      <div class="name">${esc(nameOf(product, model.lang))}</div>
      <div class="spec">${esc(product.spec ?? '')} · ${product.bottlesPerCase}瓶/件</div>
      <div class="qty">${model.lang === 'zh' ? '当前库存' : 'Stock'}: ${qtyText(model, stock.totalBottles, product)}</div>
      <div class="scan-actions">
        <button class="btn-primary sm" data-scan-act="in" data-sp="${product.id}">${model.lang === 'zh' ? '入库' : 'In'}</button>
        <button class="btn-ghost sm" data-scan-act="out" data-sp="${product.id}">${model.lang === 'zh' ? '出库' : 'Out'}</button>
        <button class="btn-ghost sm" data-scan-act="transfer" data-sp="${product.id}">${model.lang === 'zh' ? '调拨' : 'Transfer'}</button>
      </div>
    </div>`;
  }

  (el('#scanInput') as HTMLInputElement).addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    const barcode = (event.target as HTMLInputElement).value.trim();
    if (!barcode) return;
    handleScanResult(barcode);
    (event.target as HTMLInputElement).value = '';
  });

  el('#scanResult').addEventListener('click', (event) => {
    const btn = (event.target as HTMLElement).closest<HTMLElement>('[data-scan-act]');
    if (!btn) return;
    const act = btn.dataset.scanAct;
    const spId = btn.dataset.sp;
    if (!spId) return;
    stopScan();
    el('#scanMask').hidden = true;
    // 打开记一笔弹窗并预填
    openRecord(act === 'in' ? 'in' : act === 'out' ? 'out' : 'move', spId);
  });

  // ===== 拍照识别 =====
  let photoStream: MediaStream | null = null;
  let photoSession = 0;

  el('#photoBtn').addEventListener('click', async () => {
    const session = ++photoSession;
    el('#photoMask').hidden = false;
    el('#photoResult').innerHTML = '';
    // 尝试调用摄像头
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      if (session !== photoSession) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      photoStream = stream;
      const video = document.createElement('video');
      video.srcObject = photoStream;
      video.autoplay = true;
      video.playsInline = true;
      video.style.cssText = 'width:100%;max-height:250px;border-radius:4px;';
      const container = el('#photoResult');
      container.innerHTML = '';
      container.appendChild(video);
      const captureBtn = document.createElement('button');
      captureBtn.className = 'btn-primary';
      captureBtn.style.cssText = 'width:100%;margin-top:10px;';
      captureBtn.textContent = vm().lang === 'zh' ? '拍照后手动录入' : 'Capture for manual entry';
      captureBtn.onclick = () => capturePhoto(video);
      container.appendChild(captureBtn);
    } catch (e) {
      if (session !== photoSession) return;
      el('#photoResult').innerHTML = `<div style="font-size:12px;color:var(--dim);text-align:center;padding:20px">${vm().lang === 'zh' ? '摄像头不可用，请手动输入' : 'Camera unavailable, input manually'}</div>`;
      showPhotoManualInput();
    }
  });

  function stopPhoto(): void {
    if (photoStream) {
      photoStream.getTracks().forEach(t => t.stop());
      photoStream = null;
    }
  }

  el('#photoClose').addEventListener('click', () => {
    photoSession++;
    stopPhoto();
    el('#photoMask').hidden = true;
  });
  el('#photoTakeBtn').addEventListener('click', () => {
    photoSession++;
    stopPhoto();
    input('#photoInput').click();
  });
  input('#photoInput').addEventListener('change', () => {
    photoSession++;
    stopPhoto();
    const file = input('#photoInput').files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const container = el('#photoResult');
      container.innerHTML = '';
      const img = document.createElement('img');
      img.src = String(reader.result);
      img.alt = vm().lang === 'zh' ? '进货单照片' : 'Purchase receipt';
      img.style.cssText = 'width:100%;max-height:200px;object-fit:contain;border-radius:4px;margin-bottom:10px;';
      container.appendChild(img);
      showPhotoManualInput();
    };
    reader.readAsDataURL(file);
  });

  function capturePhoto(video: HTMLVideoElement): void {
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')!.drawImage(video, 0, 0);
    const img = document.createElement('img');
    img.src = canvas.toDataURL('image/jpeg');
    img.style.cssText = 'width:100%;max-height:200px;border-radius:4px;margin-bottom:10px;';
    const container = el('#photoResult');
    container.innerHTML = '';
    container.appendChild(img);
    // 显示手动输入界面（因单文件无法做真正OCR）
    showPhotoManualInput();
    stopPhoto();
  }

  function showPhotoManualInput(): void {
    const model = vm();
    const container = el('#photoResult');
    container.querySelector('[data-photo-manual]')?.remove();
    const form = document.createElement('div');
    form.dataset.photoManual = '';
    form.style.cssText = 'margin-top:10px;';
    form.innerHTML = `
      <div style="font-size:12px;margin-bottom:8px;color:var(--dim)">${model.lang === 'zh' ? '当前不支持自动识别，请对照照片手动填写酒品、数量和单位' : 'No automatic recognition. Enter product, quantity and unit manually.'}</div>
      <input type="text" id="photoName" placeholder="${model.lang === 'zh' ? '酒品名称' : 'Product name'}" style="width:100%;padding:8px;margin-bottom:8px;border:1px solid var(--line);border-radius:4px;background:transparent;color:var(--fg);">
      <input type="number" id="photoQty" min="1" placeholder="${model.lang === 'zh' ? '数量' : 'Quantity'}" style="width:100%;padding:8px;margin-bottom:8px;border:1px solid var(--line);border-radius:4px;background:transparent;color:var(--fg);">
      <select id="photoUnit" style="width:100%;padding:8px;margin-bottom:8px;border:1px solid var(--line);border-radius:4px;background:transparent;color:var(--fg);">
        <option value="bottle">${model.lang === 'zh' ? '瓶' : 'Bottles'}</option>
        <option value="case">${model.lang === 'zh' ? '件' : 'Cases'}</option>
      </select>
      <button class="btn-primary" id="photoAddBtn" style="width:100%">${model.lang === 'zh' ? '匹配酒品并填入入库单' : 'Match product and fill inbound'}</button>
    `;
    container.appendChild(form);
    document.getElementById('photoAddBtn')!.addEventListener('click', () => {
      const name = (document.getElementById('photoName') as HTMLInputElement).value.trim();
      const qty = parseInt((document.getElementById('photoQty') as HTMLInputElement).value, 10);
      if (!name || !Number.isFinite(qty) || qty <= 0) {
        showToast(model.lang === 'zh' ? '请输入名称和正数数量' : 'Enter a name and a positive quantity');
        return;
      }
      const unit = (document.getElementById('photoUnit') as HTMLSelectElement).value;
      const fillInto = (product: Product) => {
        el('#photoMask').hidden = true;
        openRecord('in', product.id);
        input('#recCase').value = unit === 'case' ? String(qty) : '0';
        input('#recBottle').value = unit === 'case' ? '0' : String(qty);
        syncRecord(false);
      };
      const query = name.toLowerCase();
      const matches = model.products
        .filter(p => [p.nameZh, p.nameEn, p.spec, p.barcode]
          .some(value => value?.toLowerCase().includes(query)))
        .sort((a, b) =>
          Number(b.nameZh === name || b.nameEn === name) - Number(a.nameZh === name || a.nameEn === name)
        )
        .slice(0, 8);
      const container = el('#photoResult');
      container.querySelector('[data-photo-candidates]')?.remove();
      const panel = document.createElement('div');
      panel.dataset.photoCandidates = '';
      panel.style.cssText = 'margin-top:10px;';
      if (matches.length === 0) {
        panel.innerHTML = `<div class="dim" style="font-size:12px;margin-bottom:8px">${model.lang === 'zh' ? '未找到匹配商品，可先新建酒品' : 'No match. Create the product first.'}</div>
          <button class="btn-primary" id="photoNewProductBtn" style="width:100%">${model.lang === 'zh' ? '新建该酒品' : 'Create product'}</button>`;
        container.appendChild(panel);
        document.getElementById('photoNewProductBtn')!.addEventListener('click', () => {
          el('#photoMask').hidden = true;
          openProductForm();
          input('#productName').value = name;
          input('#productName').focus();
        });
        return;
      }
      panel.innerHTML = `<div class="dim" style="font-size:12px;margin-bottom:6px">${model.lang === 'zh' ? '请选择匹配的酒品（精确同名优先）' : 'Choose the matching product'}</div>` +
        matches.map(product => `<button class="btn-ghost sm" data-photo-pick="${product.id}" style="display:block;width:100%;text-align:left;margin-bottom:5px">
          <b>${esc(nameOf(product, model.lang))}</b>
          <span class="dim" style="margin-left:6px">${esc(product.spec ?? '')} · ${esc(t(model, `cat${product.category.charAt(0).toUpperCase()}${product.category.slice(1)}`))}</span>
        </button>`).join('');
      container.appendChild(panel);
      panel.querySelectorAll<HTMLElement>('[data-photo-pick]').forEach(button => {
        button.onclick = () => {
          const product = model.products.find(item => item.id === button.dataset.photoPick);
          if (product) fillInto(product);
        };
      });
    });
  }

  window.addEventListener('resize', applyMode);

  // ===== 盘点任务 =====
  if (el('#newStBtn')) {
    el('#newStBtn').addEventListener('click', () => {
      const warehouse = (select('#stWarehouseSel') as HTMLSelectElement | null)?.value as SellableWarehouse | undefined;
      const cat = (select('#stCatSel') as HTMLSelectElement | null)?.value || undefined;
      const brand = (el('#stBrandInput') as HTMLInputElement | null)?.value.trim() || undefined;
      if (!warehouse) return showToast('选仓库');
      const { lines } = store.startStocktakeTask(warehouse, {
        filterCategory: (cat || undefined) as Product['category'] | undefined,
        filterBrand: brand
      });
      showToast(`已创建盘点单，${lines.length} 行`);
    });
  }

  // ===== data-sp-act：history / price =====
  document.addEventListener('click', event => {
    const btn = (event.target as HTMLElement).closest<HTMLElement>('[data-sp-act]');
    if (!btn) return;
    const act = btn.dataset.spAct!;
    const spiritId = btn.dataset.sp!;
    if (act === 'history') openSpHistory(spiritId);
    else if (act === 'price') openPriceDialog(spiritId);
  });

  // ===== 侧边面板：关闭 / 筛选 =====
  el('#sphClose').addEventListener('click', () => closeSpHistory());
  input('#sphFrom').addEventListener('change', () => {
    ui.sphFrom = dateToMs(input('#sphFrom').value);
    renderSpHistoryBody();
  });
  input('#sphTo').addEventListener('change', () => {
    ui.sphTo = dateToMs(input('#sphTo').value) + DAY - 1;
    renderSpHistoryBody();
  });
  select('#sphKind').addEventListener('change', () => {
    ui.sphKind = select('#sphKind').value;
    renderSpHistoryBody();
  });

  // ===== 调价弹窗 =====
  el('#priceClose').addEventListener('click', () => closePriceDialog());
  el('#priceCancel').addEventListener('click', () => closePriceDialog());
  el('#priceConfirm').addEventListener('click', () => {
    const model = vm();
    const raw = input('#priceNew').value.trim();
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
      showToast(model.lang === 'zh' ? '售价必须是非负整数（单位：分）' : 'Price must be a non-negative integer in cents');
      input('#priceNew').focus();
      return;
    }
    const newFen = Number(raw);
    if (!ui.priceSpiritId) return;
    store.updateProduct(ui.priceSpiritId, { referencePriceFen: newFen });
    showToast(model.lang === 'zh' ? '售价已更新' : 'Price updated');
    closePriceDialog();
  });

  // ===== 打印 =====
  const printBtn = (id: string) => {
    const node = document.getElementById(id);
    if (node) node.addEventListener('click', () => window.print());
  };
  printBtn('stockPrintBtn');
  printBtn('soPrintBtn');
  printBtn('repPrintBtn');
  printBtn('stPrintBtn');

  // ===== 销售单日期筛选 =====
  el('#soDateBar').addEventListener('click', event => {
    const btn = (event.target as HTMLElement).closest<HTMLElement>('[data-so-date]');
    if (!btn) return;
    ui.soDate = (btn.dataset.soDate ?? 'all') as typeof ui.soDate;
    renderSales(vm());
  });
  input('#soFromDate').addEventListener('change', () => {
    ui.soDate = 'custom';
    ui.soFrom = dateToMs(input('#soFromDate').value);
    renderSales(vm());
  });
  input('#soToDate').addEventListener('change', () => {
    ui.soDate = 'custom';
    ui.soTo = dateToMs(input('#soToDate').value);
    renderSales(vm());
  });
}

/* ---------- 辅助：侧边面板 / 调价弹窗 ---------- */

function dateToMs(ymd: string): number {
  if (!ymd) return 0;
  const parts = ymd.split('-').map(Number);
  const y = parts[0] ?? 0;
  const m = parts[1] ?? 1;
  const d = parts[2] ?? 1;
  return new Date(y, m - 1, d).getTime();
}

function openSpHistory(spiritId: string): void {
  const model = vm();
  const product = productById(model, spiritId);
  if (!product) return;
  ui.sphSpiritId = spiritId;
  // 默认近 30 天
  const now = Date.now();
  ui.sphFrom = now - 30 * DAY;
  ui.sphTo = now;
  ui.sphKind = '';
  const fromInput = document.getElementById('sphFrom') as HTMLInputElement;
  const toInput = document.getElementById('sphTo') as HTMLInputElement;
  if (fromInput) fromInput.value = msToDate(ui.sphFrom);
  if (toInput) toInput.value = msToDate(ui.sphTo);
  el('#sphTitle').textContent = nameOf(product, model.lang);
  el('#spHistoryPanel').hidden = false;
  renderSpHistoryBody();
}

function closeSpHistory(): void {
  el('#spHistoryPanel').hidden = true;
  ui.sphSpiritId = '';
}

function renderSpHistoryBody(): void {
  const model = vm();
  if (!ui.sphSpiritId) return;
  const product = productById(model, ui.sphSpiritId);
  if (!product) return;
  const kinds = ui.sphKind ? [ui.sphKind as any] : undefined;
  const entries = store.getSpiritEntries(ui.sphSpiritId, {
    from: ui.sphFrom || undefined,
    to: ui.sphTo || undefined,
    kinds
  });
  el('#sphBody').innerHTML = spiritHistoryHtml(model, product, entries);
}

function msToDate(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function openPriceDialog(spiritId: string): void {
  const model = vm();
  const product = productById(model, spiritId);
  if (!product) return;
  ui.priceSpiritId = spiritId;
  el('#priceSpName').textContent = nameOf(product, model.lang);
  const curFen = product.referencePriceFen;
  input('#priceCur').value = String(curFen);
  input('#priceNew').value = String(curFen);
  el('#priceMask').hidden = false;
  input('#priceNew').focus();
  input('#priceNew').select();
}

function closePriceDialog(): void {
  el('#priceMask').hidden = true;
  ui.priceSpiritId = '';
}

/* ---------- 红冲/反结账 ---------- */

function handleReverse(entryId: string): void {
  const model = vm();
  if (!confirm(t(model, 'revConfirm'))) return;
  try {
    store.reverse(entryId);
    showToast(t(model, 'undoDone'));
  } catch {
    showToast(t(model, 'errorCannotReverse'));
  }
}

function handleSoAction(action: string, orderId: string): void {
  const model = vm();
  const order = model.salesOrders.find(o => o.id === orderId);
  if (!order) return;
  const product = productById(model, order.spiritId);
  if (!product) return;
  const ctx = { now: Date.now(), nextId: () => store.nextId() };

  if (action === 'ship') {
    // 生成一条 salesOrder 关联的 out 流水，扣库存记毛利
    const bottles = order.cases * product.bottlesPerCase + order.bottles;
    if (bottles <= 0) {
      showToast('NO_QTY');
      return;
    }
    const result = shipSalesOrder(store.inventory(), product, {
      orderId,
      customerId: order.customerId,
      warehouse: order.warehouse,
      cases: order.cases,
      bottles: order.bottles,
      unitPriceFen: order.unitPriceFen,
      note: order.note
    }, ctx);
    if (!result.ok) {
      showToast(result.error.message);
      return;
    }
    store.shipSalesOrder(orderId, result.value);
    showToast(t(model, 'soShip') + ' ✓');
  } else if (action === 'cancel') {
    try {
      store.cancelSalesOrder(orderId);
      showToast(t(model, 'soCancel') + ' ✓');
    } catch (err) {
      showToast(String(err));
    }
  } else if (action === 'reverse') {
    if (!confirm(t(model, 'soReverseConfirm'))) return;
    try {
      store.reverseSalesOrder(orderId);
      showToast(t(model, 'soReverse') + ' ✓');
    } catch (err) {
      showToast(String(err));
    }
  }
}

function handleCuAction(action: string, cuId: string): void {
  const model = vm();
  const zh = model.lang === 'zh';
  const customer = model.customers.find(item => item.id === cuId);
  if (action === 'edit') {
    openCustomerForm(cuId);
    return;
  }
  if (action === 'restore') {
    store.restoreCustomer(cuId);
    addLog(zh ? '恢复客户' : 'Restore customer', customer ? customer.nameZh : cuId);
    showToast(zh ? '客户已恢复，可以继续下单' : 'Customer restored');
    return;
  }
  if (action === 'del') {
    const hasOrders = model.salesOrders.some(order => order.customerId === cuId);
    if (hasOrders) {
      if (!confirm(zh ? '该客户有历史订单，删除会丢失订单里的客户名。改为停用并保留历史？' : 'This customer has orders. Archive instead of deleting?')) return;
      store.archiveCustomer(cuId);
      addLog(zh ? '停用客户' : 'Archive customer', customer ? customer.nameZh : cuId, zh ? '启用' : 'active', zh ? '已停用，历史订单保留' : 'archived');
      showToast(zh ? '客户已停用，历史订单保留' : 'Customer archived; orders kept');
      return;
    }
    if (!confirm(zh ? '删除客户？' : 'Delete customer?')) return;
    store.deleteCustomer(cuId);
    addLog(zh ? '删除客户' : 'Delete customer', customer ? customer.nameZh : cuId);
    showToast(zh ? '客户已删除' : 'Customer deleted');
  }
}

/* ---------- 客户表单 ---------- */
function openCustomerForm(customerId?: string): void {
  const model = vm();
  const customer = customerId ? model.customers.find(item => item.id === customerId) : undefined;
  editingCustomerId = customer?.id ?? null;
  el('#customerFormTitle').textContent = customer
    ? (model.lang === 'zh' ? '编辑客户' : 'Edit customer')
    : (model.lang === 'zh' ? '新建客户' : 'New customer');
  input('#customerNameInput').value = customer?.nameZh ?? '';
  input('#customerPhoneInput').value = customer?.phone ?? '';
  input('#customerNoteInput').value = customer?.note ?? '';
  el('#customerMask').hidden = false;
  window.setTimeout(() => input('#customerNameInput').focus(), 0);
}

function closeCustomerForm(): void {
  editingCustomerId = null;
  el('#customerMask').hidden = true;
}

function saveCustomer(event: SubmitEvent): void {
  event.preventDefault();
  const model = vm();
  const name = input('#customerNameInput').value.trim();
  if (!name) {
    showToast(model.lang === 'zh' ? '请填写客户姓名' : 'Customer name is required');
    input('#customerNameInput').focus();
    return;
  }
  const phone = input('#customerPhoneInput').value.trim();
  const note = input('#customerNoteInput').value.trim();
  const duplicate = model.customers.some(customer =>
    customer.nameZh.trim() === name && customer.id !== editingCustomerId
  );
  if (duplicate) {
    showToast(model.lang === 'zh' ? '已存在同名客户' : 'Customer name already exists');
    return;
  }
  if (editingCustomerId) {
    store.updateCustomer(editingCustomerId, { nameZh: name, nameEn: name, phone, note });
    showToast(model.lang === 'zh' ? '客户资料已保存' : 'Customer saved');
  } else {
    store.addCustomer({ nameZh: name, nameEn: name, phone, note });
    showToast(model.lang === 'zh' ? '客户已创建' : 'Customer created');
  }
  closeCustomerForm();
}

/* ---------- 销售单表单 ---------- */
function fillSalesOrderForm(): void {
  const model = vm();
  const customerSelect = select('#soCustomerInput');
  const active = activeCustomers(model);
  customerSelect.innerHTML = active.length
    ? active.map(customer => `<option value="${customer.id}">${esc(customer.nameZh)}</option>`).join('')
    : `<option value="">${model.lang === 'zh' ? '暂无可选客户，请先新建' : 'No available customers'}</option>`;
  const spiritSelect = select('#soSpiritInput');
  spiritSelect.innerHTML = model.products
    .map(product => `<option value="${product.id}">${esc(nameOf(product, model.lang))}</option>`)
    .join('');
  const whSelect = select('#soWarehouseInput');
  whSelect.innerHTML = WAREHOUSES
    .map(id => `<option value="${id}">${warehouseNameOf(model, id)}</option>`)
    .join('');
  input('#soCaseInput').value = '0';
  input('#soBottleInput').value = '1';
  input('#soNoteInput').value = '';
  syncWarehouseChips();
  syncSalesOrderDisplays();
  syncSalesOrderPrice();
}

/** 发货仓库的三个选项同时以 chip 呈现，点一下就能选，不依赖原生下拉 */
function syncWarehouseChips(): void {
  const value = select('#soWarehouseInput').value;
  document.querySelectorAll<HTMLElement>('#soWarehouseChips .chip').forEach(chip => {
    chip.classList.toggle('on', chip.dataset.soWh === value);
  });
}

function syncSalesOrderPrice(): void {
  const model = vm();
  syncSalesOrderDisplays();
  const product = productById(model, select('#soSpiritInput').value);
  if (!product) return;
  const stock = stockOf(model, product.id);
  const priceFen = product.referencePriceFen || stock.averageCostFen;
  input('#soPriceInput').value = (priceFen / 100).toFixed(2);
  const pending = pendingBottlesOf(model.salesOrders, model.products, product.id);
  el('#soStockHint').textContent = model.lang === 'zh'
    ? `账面 ${stock.totalBottles} 瓶 · 待交付 ${pending} 瓶 · 可售 ${stock.totalBottles - pending} 瓶`
    : `On hand ${stock.totalBottles} · To deliver ${pending} · Sellable ${stock.totalBottles - pending}`;
}

function openSalesOrderForm(): void {
  const model = vm();
  if (model.customers.length === 0) {
    showToast(model.lang === 'zh' ? '请先新建客户，再创建销售单' : 'Create a customer first');
    openCustomerForm();
    return;
  }
  if (model.products.length === 0) {
    showToast(model.lang === 'zh' ? '暂无酒品，无法创建销售单' : 'No products available');
    return;
  }
  fillSalesOrderForm();
  el('#salesOrderMask').hidden = false;
}

function saveSalesOrder(event: SubmitEvent): void {
  event.preventDefault();
  const model = vm();
  const customerId = select('#soCustomerInput').value;
  const product = productById(model, select('#soSpiritInput').value);
  if (!customerId) {
    showToast(model.lang === 'zh' ? '请选择客户' : 'Select a customer');
    return;
  }
  if (!product) {
    showToast(model.lang === 'zh' ? '请选择酒品' : 'Select a product');
    return;
  }
  const warehouse = select('#soWarehouseInput').value as SellableWarehouse;
  const cases = intOf(input('#soCaseInput'));
  const bottles = intOf(input('#soBottleInput'));
  if (cases * product.bottlesPerCase + bottles <= 0) {
    showToast(t(model, 'errorInvalidQuantity'));
    return;
  }
  const priceFen = yuanToFen(input('#soPriceInput').value);
  if (priceFen === null) {
    showToast(t(model, 'errorInvalidPrice'));
    return;
  }
  const note = input('#soNoteInput').value.trim();
  const order = store.addSalesOrder({
    customerId,
    spiritId: product.id,
    warehouse,
    averageCostFenAtOrder: stockOf(model, product.id).averageCostFen || product.referencePriceFen,
    cases,
    bottles,
    unitPriceFen: priceFen,
    ...(note ? { note } : {})
  });
  el('#salesOrderMask').hidden = true;
  setView('sales');
  showToast(`${t(vm(), 'soCreate')} · ${order.orderNo}`);
}

/* ---------- 安全库存阈值 ---------- */
function openThresholdForm(spiritId: string, alertKey: string | null = null): void {
  const model = vm();
  const product = productById(model, spiritId);
  if (!product) return;
  thresholdProductId = spiritId;
  thresholdAlertKey = alertKey;
  el('#thresholdProduct').textContent = nameOf(product, model.lang);
  input('#thresholdValue').value = String(product.safetyStockBottles);
  el('#thresholdMask').hidden = false;
  window.setTimeout(() => input('#thresholdValue').focus(), 0);
}

function closeThresholdForm(): void {
  thresholdProductId = null;
  thresholdAlertKey = null;
  el('#thresholdMask').hidden = true;
}

function saveThreshold(event: SubmitEvent): void {
  event.preventDefault();
  const model = vm();
  if (!thresholdProductId) return;
  const raw = input('#thresholdValue').value.trim();
  if (!/^\d+$/.test(raw)) {
    showToast(model.lang === 'zh' ? '安全库存必须是非负整数' : 'Safety stock must be a non-negative integer');
    return;
  }
  const value = Number(raw);
  store.updateProduct(thresholdProductId, { safetyStockBottles: value });
  if (thresholdAlertKey) {
    const recorded = (store.snapshot.alertHandles[thresholdAlertKey] ?? [])
      .some(handle => handle.action === 'threshold');
    if (!recorded) {
      store.handleAlert(thresholdAlertKey, 'threshold', `安全库存改为 ${value} 瓶`);
    }
  }
  closeThresholdForm();
  showToast(model.lang === 'zh' ? `安全库存已保存为 ${value} 瓶` : `Safety stock saved: ${value}`);
}

/* ---------- 提货卡 ---------- */
function openGiftIssueForm(): void {
  const model = vm();
  const customerSelect = select('#giftCustomerInput');
  const giftCustomers = activeCustomers(model);
  customerSelect.innerHTML = giftCustomers.length
    ? giftCustomers.map(customer => `<option value="${customer.id}">${esc(customer.nameZh)}</option>`).join('')
    : `<option value="">${model.lang === 'zh' ? '暂无可选客户，请先新建' : 'No available customers'}</option>`;
  const spiritSelect = select('#giftSpiritInput');
  spiritSelect.innerHTML = model.products
    .map(product => `<option value="${product.id}">${esc(nameOf(product, model.lang))}</option>`)
    .join('');
  const whSelect = select('#giftWarehouseInput');
  whSelect.innerHTML = WAREHOUSES
    .map(id => `<option value="${id}">${warehouseNameOf(model, id)}</option>`)
    .join('');
  input('#giftBottlesInput').value = '1';
  input('#giftExpiryInput').value = msToDate(Date.now() + 90 * DAY);
  el('#giftIssueMask').hidden = false;
}

function saveGiftIssue(event: SubmitEvent): void {
  event.preventDefault();
  const model = vm();
  const customerId = select('#giftCustomerInput').value;
  const product = productById(model, select('#giftSpiritInput').value);
  if (!customerId) {
    showToast(model.lang === 'zh' ? '请选择客户' : 'Select a customer');
    return;
  }
  if (!product) {
    showToast(model.lang === 'zh' ? '请选择酒品' : 'Select a product');
    return;
  }
  const bottles = intOf(input('#giftBottlesInput'));
  if (bottles <= 0) {
    showToast(t(model, 'errorInvalidQuantity'));
    return;
  }
  const expiryYmd = input('#giftExpiryInput').value;
  const expiredAt = dateToMs(expiryYmd) + DAY - 1;
  if (!expiryYmd || expiredAt < Date.now()) {
    showToast(model.lang === 'zh' ? '有效期必须晚于今天' : 'Expiry must be in the future');
    return;
  }
  const warehouse = select('#giftWarehouseInput').value as SellableWarehouse;
  const stock = stockOf(model, product.id);
  const card = store.addGiftCard({
    customerId,
    spiritId: product.id,
    warehouse,
    bottles,
    issuePriceFen: product.referencePriceFen,
    issueCostFen: stock.averageCostFen,
    expiredAt,
    note: model.lang === 'zh' ? '发放登记，兑换时出库' : 'Issued; stock ships on redemption'
  });
  el('#giftIssueMask').hidden = true;
  showToast(model.lang === 'zh' ? `提货卡已发放 · #${card.id}` : `Gift card issued · #${card.id}`);
}

function openGiftRedeemForm(): void {
  const model = vm();
  el('#giftCardNumbers').innerHTML = model.giftCards
    .map(card => {
      const product = productById(model, card.spiritId);
      const label = product ? nameOf(product, model.lang) : card.spiritId;
      return `<option value="${card.id}">${esc(label)} · ${card.bottles} ${t(model, 'bottle')}</option>`;
    })
    .join('');
  input('#redeemCardNo').value = '';
  el('#redeemCardHint').textContent = model.lang === 'zh'
    ? '将校验是否有效、是否过期、是否已经兑换，并检查兑换仓库库存。'
    : 'The card is checked for status, expiry and warehouse stock before shipping.';
  el('#giftRedeemMask').hidden = false;
}

function redeemErrorText(model: ViewModel, code: string): string {
  const map: Record<string, [string, string]> = {
    CARD_NOT_FOUND: ['卡号不存在', 'Card not found'],
    CARD_ALREADY_REDEEMED: ['该卡已经兑换，不能重复使用', 'Card already redeemed'],
    CARD_EXPIRED: ['该卡已过期，不能兑换', 'Card expired'],
    PRODUCT_NOT_FOUND: ['卡内酒品不存在', 'Product missing'],
    INSUFFICIENT_STOCK: ['兑换仓库库存不足，无法出库', 'Insufficient stock in the redemption warehouse'],
    WAREHOUSE_NOT_SELLABLE: ['兑换仓库无效', 'Invalid redemption warehouse']
  };
  const entry = map[code];
  if (!entry) return code;
  return model.lang === 'zh' ? entry[0] : entry[1];
}

function submitGiftRedeem(event: SubmitEvent): void {
  event.preventDefault();
  const model = vm();
  const cardNo = input('#redeemCardNo').value.trim();
  if (!cardNo) {
    showToast(model.lang === 'zh' ? '请输入或选择卡号' : 'Enter a card number');
    return;
  }
  try {
    const result = store.redeemGiftCard(cardNo);
    const bottles = result.entries.reduce((sum, entry) => sum + Math.abs(entry.bottlesDelta), 0);
    el('#giftRedeemMask').hidden = true;
    addLog('提货卡兑换', cardNo, undefined, `${result.order.orderNo} · ${bottles}瓶`);
    showToast(model.lang === 'zh'
      ? `已兑换 #${cardNo} · 生成销售单 ${result.order.orderNo} · 出库 ${bottles} 瓶`
      : `Redeemed #${cardNo} · order ${result.order.orderNo}`);
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    const text = redeemErrorText(model, code);
    el('#redeemCardHint').textContent = text;
    showToast(text);
  }
}

/* ---------- 审批中心 / 补货单 / 清货清单 ---------- */
function draftFromApproval(request: ApprovalRequest): RecordDraft {
  return {
    type: request.kind,
    spiritId: request.spiritId,
    warehouse: request.warehouse,
    to: request.warehouse,
    cases: request.cases,
    bottles: request.bottles,
    note: request.note ?? '',
    price: (request.priceFen / 100).toFixed(2)
  };
}

function storeErrorText(model: ViewModel, error: unknown): string {
  const code = error instanceof Error ? error.message : '';
  const zh: Record<string, string> = {
    ORDER_NOT_FOUND: '补货单不存在',
    ORDER_NOT_PENDING: '补货单已处理，不能重复操作',
    ITEM_NOT_FOUND: '清货记录不存在',
    ITEM_NOT_PENDING: '清货记录已处理，不能重复操作',
    INVALID_QUANTITY: '数量必须是大于 0 的整数',
    INSUFFICIENT_STOCK: '库存不足，无法生成清货销售单',
    PRODUCT_NOT_FOUND: '酒品不存在',
    APPROVAL_NOT_FOUND: '审批申请不存在',
    APPROVAL_NOT_PENDING: '该申请已处理'
  };
  const en: Record<string, string> = {
    ORDER_NOT_FOUND: 'Restock order not found',
    ORDER_NOT_PENDING: 'Restock order already processed',
    ITEM_NOT_FOUND: 'Clearance item not found',
    ITEM_NOT_PENDING: 'Clearance item already processed',
    INVALID_QUANTITY: 'Quantity must be a positive whole number',
    INSUFFICIENT_STOCK: 'Not enough stock to create a clearance order',
    PRODUCT_NOT_FOUND: 'Product not found',
    APPROVAL_NOT_FOUND: 'Approval request not found',
    APPROVAL_NOT_PENDING: 'This request is already processed'
  };
  return (model.lang === 'zh' ? zh[code] : en[code]) ?? (model.lang === 'zh' ? '操作失败' : 'Operation failed');
}

function decideApproval(id: string, decision: 'approved' | 'rejected'): void {
  const model = vm();
  if (currentRole !== 'boss') {
    showToast(model.lang === 'zh' ? '只有老板可以审批' : 'Only the owner can approve');
    return;
  }
  const request = store.snapshot.approvalRequests.find(item => item.id === id);
  if (!request || request.status !== 'pending') {
    showToast(model.lang === 'zh' ? '该申请已处理' : 'This request is already processed');
    return;
  }
  const product = productById(model, request.spiritId);
  const label = `${approvalKindLabel(model, request.kind)} · ${product ? nameOf(product, model.lang) : request.spiritId}`;
  if (decision === 'rejected') {
    store.decideApproval(id, 'rejected', 'boss', model.lang === 'zh' ? '老板拒绝' : 'Rejected by owner');
    addLog('审批拒绝', label, undefined, `${request.quantity}瓶 · 库存未修改`, 'boss');
    showToast(model.lang === 'zh' ? '已拒绝，库存未修改' : 'Rejected; stock unchanged');
    return;
  }
  const executed = doSubmitRecord(request.applicantRole, draftFromApproval(request), true);
  if (!executed) return;
  store.decideApproval(id, 'approved', 'boss', model.lang === 'zh' ? '已批准并写入库存' : 'Approved and applied');
  addLog('审批通过', label, undefined, `${request.quantity}瓶 · 已写入库存`, 'boss');
  showToast(model.lang === 'zh' ? `已批准并执行 · ${label}` : `Approved · ${label}`);
}

function handleRestockAction(id: string, action: 'receive' | 'cancel'): void {
  const model = vm();
  const order = store.snapshot.restockOrders.find(item => item.id === id);
  if (!order) return;
  const product = productById(model, order.spiritId);
  const name = product ? nameOf(product, model.lang) : order.spiritId;
  try {
    if (action === 'receive') {
      const entries = store.receiveRestockOrder(id);
      const bottles = entries.reduce((sum, entry) => sum + Math.abs(entry.bottlesDelta), 0);
      addLog('补货到货', name, undefined, `${order.orderNo} · +${bottles}瓶`);
      showToast(model.lang === 'zh'
        ? `已确认到货 ${order.orderNo} · 入库 ${bottles} 瓶`
        : `Received ${order.orderNo} · ${bottles} bottles in`);
    } else {
      store.cancelRestockOrder(id);
      addLog('取消补货', name, undefined, order.orderNo);
      showToast(model.lang === 'zh' ? `已取消补货 ${order.orderNo}` : `Cancelled ${order.orderNo}`);
    }
  } catch (error) {
    showToast(storeErrorText(model, error));
  }
}

function handleClearanceAction(id: string, action: 'sell' | 'remove'): void {
  const model = vm();
  const item = store.snapshot.clearanceItems.find(entry => entry.id === id);
  if (!item) return;
  const product = productById(model, item.spiritId);
  const name = product ? nameOf(product, model.lang) : item.spiritId;
  try {
    if (action === 'sell') {
      openClearanceSellForm(id);
    } else {
      store.removeClearanceItem(id);
      addLog('移除清货', name);
      showToast(model.lang === 'zh' ? '已从清货清单移除' : 'Removed from clearance list');
    }
  } catch (error) {
    showToast(storeErrorText(model, error));
  }
}

function clearanceWarehouseText(model: ViewModel, warehouse: SellableWarehouse): string {
  const zh: Record<SellableWarehouse, string> = { store: '门店', warehouse: '仓库', consignment: '寄售' };
  return model.lang === 'zh' ? zh[warehouse] : warehouse;
}

function openClearanceSellForm(id: string): void {
  const model = vm();
  let preview: ReturnType<Store['clearanceSalePreview']>;
  try {
    preview = store.clearanceSalePreview(id);
  } catch (error) {
    showToast(storeErrorText(model, error));
    return;
  }
  ui.clearanceItemId = id;
  const { item, product, warehouse, available } = preview;
  el('#clearanceSellInfo').textContent = `${nameOf(product, model.lang)} · ${clearanceWarehouseText(model, warehouse)} · ${model.lang === 'zh' ? '清单剩余' : 'Listed'} ${item.bottles} ${t(model, 'bottle')} · ${model.lang === 'zh' ? '当前可用' : 'Available'} ${available} ${t(model, 'bottle')}`;
  input('#clearanceSellBottles').value = String(Math.min(item.bottles, available));
  input('#clearanceSellPrice').value = (product.referencePriceFen / 100).toFixed(2);
  select('#clearanceSellCustomer').innerHTML =
    `<option value="">${model.lang === 'zh' ? '无客户' : 'No customer'}</option>` +
    activeCustomers(model).map(customer => `<option value="${customer.id}">${esc(model.lang === 'zh' ? customer.nameZh : customer.nameEn ?? customer.nameZh)}</option>`).join('');
  select('#clearanceSellCustomer').value = '';
  select('#clearanceSellRemainder').value = 'keep';
  updateClearanceSellHints();
  el('#clearanceSellMask').hidden = false;
  input('#clearanceSellBottles').focus();
}

function updateClearanceSellHints(): void {
  const model = vm();
  const hint = el('#clearanceSellHint');
  const remainderWrap = el('#clearanceRemainderWrap');
  if (!ui.clearanceItemId) return;
  let preview: ReturnType<Store['clearanceSalePreview']>;
  try {
    preview = store.clearanceSalePreview(ui.clearanceItemId);
  } catch {
    return;
  }
  const raw = input('#clearanceSellBottles').value.trim();
  const bottles = Number(raw);
  const valid = /^\d+$/.test(raw) && bottles > 0;
  if (!valid) {
    hint.textContent = model.lang === 'zh' ? '请输入大于 0 的整数数量' : 'Enter a positive whole number';
  } else if (bottles > preview.available) {
    hint.textContent = model.lang === 'zh'
      ? `当前仅剩 ${preview.available} 瓶可出库，请调整数量或先补货`
      : `Only ${preview.available} bottles are available`;
  } else if (preview.available < preview.item.bottles) {
    hint.textContent = model.lang === 'zh'
      ? `当前仅剩 ${preview.available} 瓶，少于清单 ${preview.item.bottles} 瓶，请选择剩余差额处理方式`
      : `Only ${preview.available} of ${preview.item.bottles} bottles remain`;
  } else {
    hint.textContent = model.lang === 'zh' ? '确认后按所选客户与单价出库，并生成已发货销售单。' : 'Creates a shipped sales order with the selected customer and price.';
  }
  remainderWrap.hidden = !(valid && bottles < preview.item.bottles);
}

function submitClearanceSell(event: SubmitEvent): void {
  event.preventDefault();
  const model = vm();
  if (!ui.clearanceItemId) return;
  let preview: ReturnType<Store['clearanceSalePreview']>;
  try {
    preview = store.clearanceSalePreview(ui.clearanceItemId);
  } catch (error) {
    showToast(storeErrorText(model, error));
    return;
  }
  const raw = input('#clearanceSellBottles').value.trim();
  if (!/^\d+$/.test(raw) || Number(raw) <= 0) {
    showToast(model.lang === 'zh' ? '清货数量必须是大于 0 的整数' : 'Quantity must be a positive whole number');
    return;
  }
  const bottles = Number(raw);
  if (bottles > preview.available || bottles > preview.item.bottles) {
    updateClearanceSellHints();
    showToast(model.lang === 'zh'
      ? `当前仅剩 ${preview.available} 瓶可出库，无法按 ${bottles} 瓶出单`
      : `Only ${preview.available} bottles are available`);
    return;
  }
  const priceFen = yuanToFen(input('#clearanceSellPrice').value.trim());
  if (priceFen === null) {
    showToast(model.lang === 'zh' ? '清货单价不合法' : 'Invalid clearance price');
    return;
  }
  const customerId = select('#clearanceSellCustomer').value;
  const remainder = bottles < preview.item.bottles
    ? (select('#clearanceSellRemainder').value as 'keep' | 'close')
    : 'close';
  try {
    const result = store.sellClearanceItem(ui.clearanceItemId, {
      bottles,
      ...(customerId ? { customerId } : {}),
      unitPriceFen: priceFen,
      remainder
    });
    const productName = nameOf(preview.product, model.lang);
    const left = preview.item.bottles - bottles;
    el('#clearanceSellMask').hidden = true;
    addLog('清货出库', productName, undefined, `${result.order.orderNo} · ${bottles}瓶`);
    showToast(model.lang === 'zh'
      ? `已生成清货销售单 ${result.order.orderNo} · 出库 ${bottles} 瓶${remainder === 'keep' && left > 0 ? ` · 剩余 ${left} 瓶待清` : ''}`
      : `Clearance order ${result.order.orderNo} · ${bottles} bottles out`);
  } catch (error) {
    showToast(storeErrorText(model, error));
  }
}

/* ---------- 预警真实动作 ---------- */
function leastStockWarehouse(model: ViewModel, spiritId: string): SellableWarehouse {
  const stock = stockOf(model, spiritId);
  return WAREHOUSES.reduce(
    (least, id) => (stock.byWarehouse[id] < stock.byWarehouse[least] ? id : least),
    WAREHOUSES[0]!
  );
}

function mostStockWarehouse(model: ViewModel, spiritId: string): SellableWarehouse {
  const stock = stockOf(model, spiritId);
  return WAREHOUSES.reduce(
    (most, id) => (stock.byWarehouse[id] > stock.byWarehouse[most] ? id : most),
    WAREHOUSES[0]!
  );
}

function handleAlertAction(key: string, act: string): void {
  const model = vm();
  const alert = model.alerts.find(item => item.key === key);
  if (!alert) return;
  const product = productById(model, alert.spiritId);
  if (!product) return;
  const name = nameOf(product, model.lang);
  const stock = stockOf(model, product.id);

  if (act === 'transfer') {
    const alreadyTransferred = (store.snapshot.alertHandles[key] ?? []).some(handle => handle.action === 'transfer');
    if (alreadyTransferred) {
      showToast(model.lang === 'zh' ? '该预警已经执行过调拨，请勿重复提交' : 'Transfer already created for this alert');
      return;
    }
    const from = mostStockWarehouse(model, product.id);
    const to = leastStockWarehouse(model, product.id);
    if (from === to || stock.byWarehouse[from] <= 0) {
      showToast(model.lang === 'zh' ? '没有可调拨的库存，请改用补货单' : 'No stock available to transfer');
      return;
    }
    const need = Math.max(1, product.safetyStockBottles - stock.byWarehouse[to]);
    const bottles = Math.min(stock.byWarehouse[from], need);
    const result = transferStock(store.inventory(), product, {
      from,
      to,
      cases: 0,
      bottles,
      note: model.lang === 'zh' ? '预警一键调拨' : 'Alert transfer'
    }, { now: Date.now(), nextId: () => store.nextId() });
    if (!result.ok) {
      showToast(result.error.message);
      return;
    }
    store.commit(result.value);
    const note = `${warehouseNameOf(model, from)} → ${warehouseNameOf(model, to)} · ${bottles} ${t(model, 'bottle')}`;
    store.handleAlert(key, 'transfer', `调拨 ${note}`);
    addLog('预警调拨', name, undefined, note);
    showToast(model.lang === 'zh' ? `已生成调拨单 · ${note}` : `Transfer created · ${bottles} btls`);
    return;
  }

  if (act === 'restock') {
    const existed = store.snapshot.restockOrders.some(order => order.alertKey === key);
    const warehouse = leastStockWarehouse(model, product.id);
    const bottles = Math.max(1, product.safetyStockBottles - stock.byWarehouse[warehouse]);
    const order = store.addRestockOrder({
      alertKey: key,
      spiritId: product.id,
      warehouse,
      bottles,
      note: model.lang === 'zh' ? '预警生成补货单' : 'Created from alert'
    });
    if (!existed) {
      store.handleAlert(key, 'restock', `补货单 ${order.orderNo}`);
      addLog('生成补货单', name, undefined, `${order.orderNo} · ${bottles}瓶`);
    }
    showToast(model.lang === 'zh'
      ? `${existed ? '已存在补货单' : '已生成补货单'} ${order.orderNo} · ${bottles} 瓶`
      : `${existed ? 'Existing' : 'Created'} restock order ${order.orderNo}`);
    return;
  }

  if (act === 'clearance') {
    if (stock.totalBottles <= 0) {
      showToast(model.lang === 'zh'
        ? '库存为 0，不能加入清货清单，请改用补货单'
        : 'No stock to clear; create a restock order instead');
      return;
    }
    const existed = store.snapshot.clearanceItems.some(item => item.alertKey === key && item.status === 'pending');
    const item = store.addClearanceItem({
      alertKey: key,
      spiritId: product.id,
      bottles: stock.totalBottles,
      warehouse: mostStockWarehouse(model, product.id),
      note: model.lang === 'zh' ? '预警加入清货清单' : 'Added from alert'
    });
    if (!existed) {
      store.handleAlert(key, 'clearance', `清货清单：${item.bottles} 瓶`);
      addLog('加入清货清单', name, undefined, `${item.bottles}瓶`);
    }
    showToast(model.lang === 'zh'
      ? `${existed ? '该酒品已在清货清单' : '已加入清货清单'} · ${item.bottles} 瓶`
      : `${existed ? 'Already in' : 'Added to'} clearance list`);
    return;
  }

  if (act === 'threshold') {
    openThresholdForm(product.id, key);
    return;
  }

  if (act === 'ignore') {
    store.handleAlert(key, 'ignored', `忽略：${name}`);
    showToast(model.lang === 'zh' ? `已忽略：${name}` : `Ignored: ${name}`);
  }
}

/* ---------- 导出 / 对比 ---------- */
function csvCell(value: string | number): string {
  const text = String(value ?? '');
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function downloadCsv(filename: string, rows: Array<Array<string | number>>): void {
  const csv = rows.map(row => row.map(csvCell).join(',')).join('\r\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function statusLabelOf(model: ViewModel, product: Product): string {
  const status = statusOf(model, product);
  return status === 'ok'
    ? (model.lang === 'zh' ? '正常' : 'OK')
    : t(model, status);
}

/* ===== 酒品选择器：搜索 + 点选，绕开原生下拉在各端渲染不一致的问题 ===== */
const PICKER_LIMIT = 80;

function pickerMatch(product: Product, query: string): boolean {
  if (!query) return true;
  return [product.nameZh, product.nameEn, product.brandZh, product.brandEn, product.spec ?? '', product.id]
    .join(' ')
    .toLowerCase()
    .includes(query);
}

function renderPickerList(): void {
  if (!pickerState) return;
  const model = vm();
  const query = input('#pickerSearch').value.trim().toLowerCase();
  const rows: string[] = [];
  if (pickerState.extraTop && (!query || pickerState.extraTop.label.toLowerCase().includes(query))) {
    rows.push(`<div class="picker-row" data-pick="${pickerState.extraTop.id}" style="color:var(--gold)"><span>${esc(pickerState.extraTop.label)}</span></div>`);
  }
  // 客户等自定义列表
  if (pickerState.items) {
    const items = pickerState.items.filter(item => !query || `${item.label} ${item.sub ?? ''}`.toLowerCase().includes(query));
    for (const item of items.slice(0, PICKER_LIMIT)) {
      rows.push(`<div class="picker-row" data-pick="${item.id}"><span>${esc(item.label)}</span><span class="sub">${esc(item.sub ?? '')}</span></div>`);
    }
    if (items.length === 0) {
      rows.push(`<div class="picker-empty">${model.lang === 'zh' ? '没有匹配的客户' : 'No matching customer'}</div>`);
    }
    el('#pickerList').innerHTML = rows.join('');
    return;
  }
  const matched = model.products.filter(product => pickerMatch(product, query));
  for (const product of matched.slice(0, PICKER_LIMIT)) {
    const stock = stockOf(model, product.id);
    const pending = pendingBottlesOf(model.salesOrders, model.products, product.id);
    const spec = product.spec ? ` <span style="color:var(--muted)">${esc(product.spec)}</span>` : '';
    const tail = pending > 0 ? ` · ${t(model, 'pendingShip')} ${pending}` : '';
    rows.push(
      `<div class="picker-row" data-pick="${product.id}"><span>${esc(nameOf(product, model.lang))}${spec}</span><span class="sub">${stock.totalBottles} ${t(model, 'bottleUnit')}${tail}</span></div>`
    );
  }
  if (matched.length === 0) {
    rows.push(`<div class="picker-empty">${model.lang === 'zh' ? '没有匹配的酒品，可换个关键词或点上方「新建商品」' : 'No match'}</div>`);
  } else if (matched.length > PICKER_LIMIT) {
    rows.push(`<div class="picker-empty">${model.lang === 'zh' ? `共 ${matched.length} 条，只显示前 ${PICKER_LIMIT} 条，继续输入可缩小范围` : `Showing first ${PICKER_LIMIT} of ${matched.length}`}</div>`);
  }
  el('#pickerList').innerHTML = rows.join('');
}

function openPicker(options: {
  title: string;
  onPick: (id: string) => void;
  extraTop?: { id: string; label: string };
  items?: Array<{ id: string; label: string; sub?: string }>;
}): void {
  pickerState = options;
  el('#pickerTitle').textContent = options.title;
  input('#pickerSearch').value = '';
  input('#pickerSearch').placeholder = options.items
    ? (vm().lang === 'zh' ? '搜索客户姓名 / 电话' : 'Search customer')
    : (vm().lang === 'zh' ? '搜索酒品 / 品牌 / 规格' : 'Search product');
  renderPickerList();
  el('#pickerMask').hidden = false;
}

function closePicker(): void {
  pickerState = null;
  el('#pickerMask').hidden = true;
}

/** 展示行文案：替代原生下拉的可视部分 */
function setPickText(selector: string, text: string): void {
  const node = document.querySelector<HTMLElement>(`${selector} .pick-text`);
  if (node) node.textContent = text;
}

function productPickLabel(product: Product, model: ViewModel): string {
  return model.lang === 'zh' ? product.nameZh : product.nameEn;
}

function syncSalesOrderDisplays(): void {
  const model = vm();
  const customer = model.customers.find(item => item.id === select('#soCustomerInput').value);
  setPickText('#soCustomerDisplay', customer ? customer.nameZh : t(model, 'pickCustomer'));
  const product = productById(model, select('#soSpiritInput').value);
  setPickText('#soSpiritDisplay', product ? productPickLabel(product, model) : t(model, 'pickSpirit'));
}

function syncRecordDisplay(model: ViewModel): void {
  const id = select('#recSpirit').value;
  const product = id === NEW_PRODUCT_VALUE ? undefined : productById(model, id);
  setPickText('#recSpiritDisplay', product ? productPickLabel(product, model) : t(model, 'pickSpirit'));
}

function openRecordProductPicker(): void {
  const model = vm();
  openPicker({
    title: model.lang === 'zh' ? '选择酒品' : 'Pick a product',
    extraTop: { id: NEW_PRODUCT_VALUE, label: t(model, 'newProductOption') },
    onPick: id => {
      if (id === NEW_PRODUCT_VALUE) {
        openProductForm();
        return;
      }
      // 先按最新商品列表重建下拉，再写回选中值，保证新商品也能被选中
      fillRecord(vm());
      select('#recSpirit').value = id;
      ui.priceContext = '';
      syncRecord(true);
    }
  });
}

function openSalesProductPicker(): void {
  const model = vm();
  openPicker({
    title: model.lang === 'zh' ? '选择酒品' : 'Pick a product',
    onPick: id => {
      const target = select('#soSpiritInput');
      target.value = id;
      target.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
}

function openCustomerPicker(): void {
  const model = vm();
  openPicker({
    title: model.lang === 'zh' ? '选择客户' : 'Pick a customer',
    items: activeCustomers(model).map(customer => ({
      id: customer.id,
      label: customer.nameZh,
      sub: customer.phone ?? ''
    })),
    onPick: id => {
      const target = select('#soCustomerInput');
      target.value = id;
      target.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
}

/** 导出候选：范围（全部 / 当前筛选）× 余额为 0 的酒品是否保留 */
function exportCandidates(): Product[] {
  const model = vm();
  const base = ui.exportScope === 'all' ? model.products : sortedFiltered(model);
  if (ui.exportZero === 'show') return [...base];
  return base.filter(product => {
    const stock = stockOf(model, product.id);
    return stock.totalBottles > 0 || stock.inTransit > 0;
  });
}

function renderExportDialog(): void {
  const model = vm();
  const list = exportCandidates();
  document.querySelectorAll<HTMLElement>('#exportScopeChips .chip').forEach(chip => {
    chip.classList.toggle('on', chip.dataset.expScope === ui.exportScope);
  });
  document.querySelectorAll<HTMLElement>('#exportZeroChips .chip').forEach(chip => {
    chip.classList.toggle('on', chip.dataset.expZero === ui.exportZero);
  });
  const zeroCount = model.products.filter(product => {
    const stock = stockOf(model, product.id);
    return stock.totalBottles === 0 && stock.inTransit === 0;
  }).length;
  const total = ui.exportScope === 'all' ? model.products.length : sortedFiltered(model).length;
  el('#exportHint').textContent = model.lang === 'zh'
    ? `将导出 ${list.length} 行（共 ${total} 款，余额为 0 的 ${zeroCount} 款${ui.exportZero === 'hide' ? '已排除' : '会保留'}）。`
    : `Export ${list.length} of ${total} rows; ${zeroCount} zero-balance rows ${ui.exportZero === 'hide' ? 'excluded' : 'included'}.`;
}

function openExportDialog(): void {
  renderExportDialog();
  el('#exportMask').hidden = false;
}

function exportStockCsv(list: Product[]): void {
  const model = vm();
  const header = [
    model.lang === 'zh' ? '分类' : 'Category',
    model.lang === 'zh' ? '酒品' : 'Product',
    model.lang === 'zh' ? '品牌' : 'Brand',
    model.lang === 'zh' ? '规格' : 'Spec',
    model.lang === 'zh' ? '门店' : 'Store',
    model.lang === 'zh' ? '仓库' : 'Warehouse',
    model.lang === 'zh' ? '在途' : 'Transit',
    model.lang === 'zh' ? '寄售' : 'Consignment',
    model.lang === 'zh' ? '总库存(瓶)' : 'Total bottles',
    model.lang === 'zh' ? '待交付(瓶)' : 'To deliver',
    model.lang === 'zh' ? '可售(瓶)' : 'Sellable',
    model.lang === 'zh' ? '平均成本(元/瓶)' : 'Avg cost',
    model.lang === 'zh' ? '参考价(元/瓶)' : 'Ref price',
    model.lang === 'zh' ? '库存金额(元)' : 'Stock value',
    model.lang === 'zh' ? '浮动盈亏(元)' : 'Unrealized PnL',
    model.lang === 'zh' ? '状态' : 'Status'
  ];
  const rows = list.map(product => {
    const stock = stockOf(model, product.id);
    const valueFen = stock.remainingCostFen;
    const pnl = (product.referencePriceFen - stock.averageCostFen) * stock.totalBottles;
    const pending = pendingBottlesOf(model.salesOrders, model.products, product.id);
    return [
      t(model, `cat${product.category.charAt(0).toUpperCase()}${product.category.slice(1)}`),
      nameOf(product, model.lang),
      brandOf(product, model.lang),
      product.spec ?? '',
      stock.byWarehouse.store,
      stock.byWarehouse.warehouse,
      stock.inTransit,
      stock.byWarehouse.consignment,
      stock.totalBottles,
      pending,
      stock.totalBottles - pending,
      (stock.averageCostFen / 100).toFixed(2),
      (product.referencePriceFen / 100).toFixed(2),
      (valueFen / 100).toFixed(2),
      (pnl / 100).toFixed(2),
      statusLabelOf(model, product)
    ];
  });
  const stamp = msToDate(Date.now());
  downloadCsv(model.lang === 'zh' ? `醇藏库存视图-${stamp}.csv` : `chuncang-stock-${stamp}.csv`, [header, ...rows]);
}

function openCompare(): void {
  const model = vm();
  if (ui.compare.length < 2) {
    showToast(model.lang === 'zh' ? '至少勾选 2 款酒再对比' : 'Select at least 2 spirits');
    return;
  }
  const products = ui.compare
    .map(id => productById(model, id))
    .filter((product): product is Product => !!product);
  if (products.length < 2) {
    showToast(model.lang === 'zh' ? '至少勾选 2 款酒再对比' : 'Select at least 2 spirits');
    return;
  }
  const headers = products
    .map(product => `<th>${esc(nameOf(product, model.lang))}<br><span class="dim">${esc(product.spec ?? '')}</span></th>`)
    .join('');
  const row = (label: string, render: (product: Product) => string): string =>
    `<tr><td>${label}</td>${products.map(product => `<td>${render(product)}</td>`).join('')}</tr>`;
  const body = [
    row(model.lang === 'zh' ? '总库存' : 'Total stock', product => {
      const stock = stockOf(model, product.id);
      return `${qtyText(model, stock.totalBottles, product)}<span class="dim">（${stock.totalBottles} ${t(model, 'bottle')}）</span>`;
    }),
    ...WAREHOUSES.map(id =>
      row(warehouseNameOf(model, id), product => `${stockOf(model, product.id).byWarehouse[id]} ${t(model, 'bottle')}`)
    ),
    row(model.lang === 'zh' ? '平均成本' : 'Avg cost', product => money(stockOf(model, product.id).averageCostFen)),
    row(model.lang === 'zh' ? '参考价' : 'Ref price', product => money(product.referencePriceFen)),
    row(model.lang === 'zh' ? '库存金额' : 'Stock value', product => money(stockOf(model, product.id).remainingCostFen)),
    row(model.lang === 'zh' ? '浮动盈亏' : 'Unrealized PnL', product => {
      const stock = stockOf(model, product.id);
      const pnl = (product.referencePriceFen - stock.averageCostFen) * stock.totalBottles;
      return `<span class="${pnl >= 0 ? 'up' : 'down'}">${signedMoney(pnl)}</span>`;
    }),
    row(model.lang === 'zh' ? '状态' : 'Status', product => statusLabelOf(model, product)),
    row(model.lang === 'zh' ? '近期流水' : 'Recent flows', product => {
      const entries = store.getSpiritEntries(product.id).slice(0, 3);
      if (entries.length === 0) return '<span class="dim">—</span>';
      return entries.map(entry =>
        `<span class="compare-flow">${shortDate(model, entry.occurredAt)} · ${warehouseNameOf(model, entry.warehouse)} ${entry.bottlesDelta > 0 ? '+' : ''}${entry.bottlesDelta} ${t(model, 'bottle')}</span>`
      ).join('');
    })
  ].join('');
  el('#compareBody').innerHTML = `<div style="overflow-x:auto"><table class="compare-table">
    <thead><tr><th>${model.lang === 'zh' ? '对比项' : 'Field'}</th>${headers}</tr></thead>
    <tbody>${body}</tbody>
  </table></div>`;
  el('#compareMask').hidden = false;
}


const VIEW_LABEL: Record<View, [string, string]> = {
  stock: ['库存', 'Stock'],
  alert: ['预警', 'Alerts'],
  market: ['行情', 'Market'],
  sales: ['销售', 'Sales'],
  report: ['报表', 'Report'],
  customer: ['客户', 'Customers'],
  gift: ['提货卡', 'Gift cards'],
  ledgers: ['流水台账', 'Ledgers'],
  stocktake: ['盘点', 'Stocktake'],
  approval: ['审批', 'Approvals'],
  restock: ['补货单', 'Restock orders'],
  clearance: ['清货清单', 'Clearance']
};

/** 打印件页眉：当前模块标题 + 打印时间，避免打印整站内容 */
function setupPrintMeta(): void {
  const node = document.createElement('div');
  node.id = 'printMeta';
  node.className = 'print-meta';
  document.body.prepend(node);
  const update = () => {
    const model = vm();
    const zh = model.lang === 'zh';
    const label = VIEW_LABEL[ui.view][zh ? 0 : 1];
    const stamp = new Date().toLocaleString(zh ? 'zh-CN' : 'en-US');
    node.textContent = `${zh ? '醇藏' : 'Chuncang'} · ${label} · ${stamp}`;
  };
  window.addEventListener('beforeprint', update);
}

store.subscribe(renderAll);

// 多标签页同步：其它标签页写入后重载本页状态，避免互相覆盖
window.addEventListener('storage', event => {
  if (event.key !== STORAGE_KEY) return;
  if (store.reloadFromStorage()) {
    cachedSeries = null;
    renderAll();
  }
});

setupPrintMeta();
bind();
renderAll();

if (corrupted) {
  const bar = document.querySelector<HTMLElement>('#corruptBar');
  if (bar) bar.style.display = 'flex';
  document.querySelector<HTMLElement>('#corruptBarBtn')?.addEventListener('click', () => {
    document.querySelector<HTMLElement>('#entryBackup')?.click();
  });
}
if (corrupted) showToast(t(vm(), 'storageCorrupted'));
window.setTimeout(maybeShowP0, 600);
window.setTimeout(maybeShowP1, 2200);
