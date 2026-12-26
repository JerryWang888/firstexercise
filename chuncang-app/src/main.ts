// 全局角色状态（提前声明供 submitRecord 使用）
type Role = 'boss' | 'sales' | 'warehouse' | 'finance';
var currentRole: Role = (localStorage.getItem('chuncang-role') as Role) || 'boss';

import { Store, browserStorage } from './application/store';
import { marketSeries } from './data/market';
import { adjustStock, issueStock, receiveStock, shipSalesOrder, transferStock } from './domain/inventory-commands';
import { projectReport, startOfDay, startOfMonth, startOfYear, endOfDay, endOfMonth, endOfYear } from './domain/report-projector';
import { yuanToFen } from './domain/money';
import type { Category, LedgerEntry, Product, SellableWarehouse } from './domain/models';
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

type View = 'stock' | 'alert' | 'market' | 'sales' | 'report' | 'customer' | 'gift' | 'ledgers' | 'stocktake';
type RecType = 'in' | 'out' | 'move' | 'check' | 'return' | 'exchange' | 'damage' | 'supplier-return' | 'internal';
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
function createStore(): Store {
  const storage = browserStorage();
  try {
    return new Store(storage, { now: () => Date.now() });
  } catch {
    corrupted = true;
    storage?.removeItem('chuncang.state.v2');
    return new Store(storage, { now: () => Date.now() });
  }
}

const store = createStore();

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
  priceSpiritId: '' as string
};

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
  const items: Array<[string, string]> = [
    ['all', `全部 (${counts.all})`],
    ['baijiu', `白酒 (${counts.baijiu})`],
    ['wine', `红酒 (${counts.wine})`],
    ['whisky', `洋酒 (${counts.whisky})`],
    ['beer', `啤酒 (${counts.beer})`]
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
    `<button class="chip ${ui.brand === 'all' ? 'on' : ''}" data-brand="all">全部品牌</button>` +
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
  el('#whChips').innerHTML = [
    ['all', `全部 (${counts.all})`],
    ['store', `门店 (${counts.store})`],
    ['warehouse', `仓库 (${counts.warehouse})`],
    ['consignment', `寄售 (${counts.consignment})`]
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
  const catLabels: Record<string, string> = { baijiu: '🥃 白酒', wine: '🍷 红酒', whisky: '🥃 洋酒', beer: '🍺 啤酒' };
  let html = '';
  const grandTotalBottles = [...byCat.values()].reduce((s, c) => s + c.bottles, 0);
  const grandTotalCost = [...byCat.values()].reduce((s, c) => s + c.cost, 0);
  html += `<div class="agg-grand">合计 ${list.length} 款 · 总库存 ${grandTotalBottles.toLocaleString()} · 总金额 ¥${(grandTotalCost / 100).toLocaleString(undefined, { maximumFractionDigits: 0 })}</div>`;
  for (const [cat, g] of [...byCat.entries()].sort((a, b) => b[1].cost - a[1].cost)) {
    html += `<div class="agg-cat"><div class="agg-cat-head"><b>${catLabels[cat] ?? cat}</b> <span class="agg-sub">${g.count} 款 · 库存 ${g.bottles.toLocaleString()} · ¥${(g.cost / 100).toLocaleString(undefined, { maximumFractionDigits: 0 })}</span></div>`;
    const sorted = [...g.brands.entries()].sort((a, b) => b[1].cost - a[1].cost);
    for (const [brand, b] of sorted) {
      html += `<div class="agg-brand"><span>${brand}</span> <span>${b.count} 款</span> <span>${b.bottles.toLocaleString()} 单位</span> <span>¥${(b.cost / 100).toLocaleString(undefined, { maximumFractionDigits: 0 })}</span></div>`;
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

function renderTable(model: ViewModel): void {
  const dir = ui.sortDir;
  let list = filtered(model).slice();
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
    } else if (ui.sort === 'status') { left = statusOf(model, a).charCodeAt(0); right = statusOf(model, b).charCodeAt(0); }
    else { left = stockOf(model, a.id).totalBottles; right = stockOf(model, b.id).totalBottles; }
    return (left - right) * dir;
  });
  // 分页
  const total = list.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (ui.page > totalPages) ui.page = totalPages;
  const start = (ui.page - 1) * PAGE_SIZE;
  const pageSlice = list.slice(start, start + PAGE_SIZE);
  el('#tableBody').innerHTML = pageSlice.map(product => tableRowHtml(model, product, ui.selected === product.id)).join('');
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
  const groups = (['P0', 'P1', 'P2'] as const)
    .map(level => {
      const items = list.filter(alert => alert.level === level);
      if (!items.length) return '';
      return `<div class="alert-group">
        <div class="group-t">${level} · ${items.length}</div>
        ${items.map(alert => alertListRowHtml(model, alert)).join('')}
      </div>`;
    })
    .join('');
  el('#alertBody').innerHTML = groups || `<div class="empty"><b>${t(model, 'emptyAlert')}</b></div>`;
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
  el('#ledgerBody').innerHTML = ledgerHtml(model);
  document.querySelectorAll<HTMLElement>('#ledgerBody .ledger-rev').forEach(btn => {
    btn.onclick = () => handleReverse(btn.dataset.entry!);
  });
}

function renderStocktake(model: ViewModel): void {
  el('#stocktakeBody').innerHTML = stocktakeHtml(model);
  // 编辑实盘数量
  document.querySelectorAll<HTMLInputElement>('#stocktakeBody .st-physical').forEach(inp => {
    inp.addEventListener('change', () => {
      store.updateStocktakeLine(inp.dataset.line!, Number(inp.value) || 0);
    });
  });
  document.querySelectorAll<HTMLInputElement>('#stocktakeBody .st-note').forEach(inp => {
    inp.addEventListener('change', () => {
      store.updateStocktakeLine(inp.dataset.line!, 0, inp.value);
    });
  });
  // 提交盘点
  document.querySelectorAll<HTMLElement>('#stocktakeBody [data-st-submit]').forEach(btn => {
    btn.onclick = () => {
      try {
        const entries = store.submitStocktakeTask(btn.dataset.stSubmit!);
        showToast(`已提交盘点，生成 ${entries.length} 条差异流水`);
      } catch (err) {
        showToast(String(err));
      }
    };
  });
}

/* ---------- 记一笔 ---------- */
function fillRecord(model: ViewModel): void {
  const spirit = select('#recSpirit');
  const keepSpirit = spirit.value;
  spirit.innerHTML = recordOptionHtml(model);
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
  return productById(model, select('#recSpirit').value) ?? model.products[0];
}

function recordQuantity(product: Product): number {
  return intOf(input('#recCase')) * product.bottlesPerCase + intOf(input('#recBottle'));
}

function syncRecord(forcePrice: boolean): void {
  const model = vm();
  const product = recordProduct(model);
  if (!product) return;
  const stock = stockOf(model, product.id);

  el('#recordStockHint').textContent = qtyText(model, stock.totalBottles, product);
  document.querySelectorAll<HTMLElement>('#recType button').forEach(button => {
    button.classList.toggle('on', button.dataset.rt === ui.recordType);
  });
  el('#recToWrap').hidden = ui.recordType !== 'move' && ui.recordType !== 'exchange';
  el('#recPriceWrap').hidden = ui.recordType === 'move' || ui.recordType === 'check' || ui.recordType === 'exchange';
  el('#recNoteWrap').hidden = ui.recordType === 'check';
  const priceLabelMap: Record<string, string> = {
    out: t(model, 'fPrice'),
    return: t(model, 'fPrice'),
    'supplier-return': t(model, 'fCost'),
    damage: t(model, 'fCost'),
    internal: t(model, 'fCost')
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
    internal: t(model, 'confirmInternal')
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
  if (ui.recordType === 'in') {
    sum.innerHTML = `<span>${t(model, 'stockAfter')}</span><b>${qtyText(model, stock.totalBottles, product)} → ${qtyText(model, stock.totalBottles + quantity, product)}</b>`;
  } else if (ui.recordType === 'out') {
    const profit = (priceFen - stock.averageCostFen) * quantity;
    sum.innerHTML = `<span>${t(model, 'profit')}</span><b class="${profit >= 0 ? 'up' : 'down'}">${signedMoney(profit)}</b>`;
  } else if (ui.recordType === 'move') {
    sum.innerHTML = `<span>${t(model, 'stockAfter')}</span><b>${qtyText(model, stock.totalBottles, product)}</b>`;
  } else {
    const delta = quantity - stock.byWarehouse[select('#recWh').value as SellableWarehouse];
    sum.innerHTML = `<span>${t(model, 'diff')}</span><b>${delta >= 0 ? '+' : '−'}${qtyText(model, Math.abs(delta), product)}</b>`;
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

  const product = store.addProduct({
    nameZh: name,
    nameEn: name,
    category: select('#productCategory').value as Category,
    bottlesPerCase,
    referencePriceFen,
    safetyStockBottles,
    ...(brand ? { brandZh: brand, brandEn: brand } : {}),
    ...(spec ? { spec } : {})
  });
  closeProductForm();
  select('#recSpirit').value = product.id;
  ui.priceContext = '';
  syncRecord(true);
  addLog('新建商品', name, undefined, `${bottlesPerCase}瓶/件`);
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

function submitRecord(): void {
  const model = vm();
  const product = recordProduct(model);
  if (!product) return;
  const warehouse = select('#recWh').value as SellableWarehouse;
  const to = select('#recTo').value as SellableWarehouse;
  const cases = intOf(input('#recCase'));
  const bottles = intOf(input('#recBottle'));
  const quantity = recordQuantity(product);
  const note = input('#recNote').value.trim();

  if (ui.recordType !== 'check' && quantity <= 0) {
    showToast(t(model, 'errorInvalidQuantity'));
    return;
  }
  if (ui.recordType === 'move' && warehouse === to) {
    showToast(t(model, 'errorInvalidWarehouse'));
    return;
  }

  // 关键操作需要审批（非老板角色）
  const criticalTypes = ['check', 'damage', 'supplier-return'];
  if (criticalTypes.includes(ui.recordType) && currentRole !== 'boss') {
    const actionName = ui.recordType === 'check' ? '盘点调整' : ui.recordType === 'damage' ? '破损出库' : '供应商退货';
    const requester = currentRole;
    requireApproval(actionName, nameOf(product, model.lang), () => {
      doSubmitRecord(requester);
    });
    return;
  }

  doSubmitRecord();
}

function doSubmitRecord(operatorRole: Role = currentRole): void {
  const model = vm();
  const product = recordProduct(model);
  if (!product) return;
  const warehouse = select('#recWh').value as SellableWarehouse;
  const to = select('#recTo').value as SellableWarehouse;
  const cases = intOf(input('#recCase'));
  const bottles = intOf(input('#recBottle'));
  const quantity = recordQuantity(product);
  const note = input('#recNote').value.trim();

  let priceFen = 0;
  if (['in', 'out', 'return', 'supplier-return', 'damage', 'internal'].includes(ui.recordType)) {
    const parsed = yuanToFen(input('#recPrice').value);
    if (parsed === null) {
      showToast(t(model, 'errorInvalidPrice'));
      return;
    }
    priceFen = parsed;
  }

  const ctx = { now: Date.now(), nextId: () => store.nextId() };
  const inventory = store.inventory();
  const base = { warehouse, cases, bottles, ...(note ? { note } : {}) };

  let result;
  if (ui.recordType === 'in') {
    result = receiveStock(inventory, product, { ...base, unitCostFen: priceFen }, ctx);
  } else if (ui.recordType === 'out') {
    result = issueStock(inventory, product, { ...base, unitPriceFen: priceFen }, ctx);
  } else if (ui.recordType === 'move') {
    result = transferStock(inventory, product, { from: warehouse, to, cases, bottles, ...(note ? { note } : {}) }, ctx);
  } else if (ui.recordType === 'check') {
    result = adjustStock(inventory, product, {
      warehouse,
      kind: 'stocktake',
      physicalBottles: quantity,
      ...(note ? { note } : {})
    }, ctx);
  } else if (ui.recordType === 'return') {
    // 销售退货：入库
    result = receiveStock(inventory, product, { ...base, unitCostFen: priceFen }, ctx);
  } else if (ui.recordType === 'exchange') {
    // 换货：先出库再入库（简化：只做出库）
    result = issueStock(inventory, product, { ...base, unitPriceFen: priceFen }, ctx);
  } else if (ui.recordType === 'damage') {
    // 破损：出库
    result = issueStock(inventory, product, { ...base, unitPriceFen: 0 }, ctx);
  } else if (ui.recordType === 'supplier-return') {
    // 供应商退货：出库
    result = issueStock(inventory, product, { ...base, unitPriceFen: priceFen }, ctx);
  } else if (ui.recordType === 'internal') {
    // 内部领用：出库
    result = issueStock(inventory, product, { ...base, unitPriceFen: 0 }, ctx);
  } else {
    result = adjustStock(inventory, product, {
      warehouse,
      kind: 'stocktake',
      physicalBottles: quantity,
      ...(note ? { note } : {})
    }, ctx);
  }

  if (!result.ok) {
    const key = errorKey(result.error.code);
    showToast(key ? t(model, key) : result.error.message);
    return;
  }

  // 记录操作日志
  const actionNames: Record<string, string> = {
    in: '入库', out: '出库', move: '调拨', check: '盘点', return: '销售退货',
    exchange: '换货', damage: '破损', 'supplier-return': '供应商退货', internal: '内部领用'
  };
  addLog(actionNames[ui.recordType] ?? ui.recordType, nameOf(product, model.lang), undefined, `${quantity}瓶`, operatorRole);

  const entries = result.value;
  closeAll();
  store.commit(entries);
  const fresh = vm();
  let message = '';
  if (ui.recordType === 'in') {
    message = `${t(fresh, 'flowIn')} ${qtyText(fresh, quantity, product)} · ${t(fresh, 'stockAfter')} ${qtyText(fresh, stockOf(fresh, product.id).totalBottles, product)}`;
  } else if (ui.recordType === 'out') {
    const profit = entries[0]?.grossProfitFen ?? 0;
    message = `${t(fresh, 'flowOut')} ${qtyText(fresh, quantity, product)} · ${t(fresh, 'profit')} ${signedMoney(profit)}`;
  } else if (ui.recordType === 'move') {
    message = `${t(fresh, 'flowMoveOut')} ${qtyText(fresh, quantity, product)} · ${warehouseNameOf(fresh, warehouse)} → ${warehouseNameOf(fresh, to)}`;
  } else if (ui.recordType === 'check') {
    const delta = entries[0]?.bottlesDelta ?? 0;
    message = `${t(fresh, 'flowCheck')} · ${t(fresh, 'diff')} ${delta >= 0 ? '+' : '−'}${qtyText(fresh, Math.abs(delta), product)}`;
  } else {
    const labelMap: Record<string, string> = {
      return: t(fresh, 'flowReturn'),
      exchange: t(fresh, 'flowExchange'),
      damage: t(fresh, 'flowDamage'),
      'supplier-return': t(fresh, 'flowSupplierReturn'),
      internal: t(fresh, 'flowInternal')
    };
    const label = labelMap[ui.recordType] ?? ui.recordType;
    message = `${label} ${qtyText(fresh, quantity, product)}`;
  }
  showToast(message, entries[0]?.id);
}

function warehouseNameOf(model: ViewModel, id: SellableWarehouse): string {
  return t(model, id === 'store' ? 'whStore' : id === 'warehouse' ? 'whWarehouse' : 'whConsign');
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
  const alert = store
    .alerts()
    .find(item => item.level === 'P0' && now - (store.p0Seen[item.key] ?? 0) > DAY);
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
  el('#p1View').onclick = () => {
    el('#p1pop').classList.remove('on');
    openDetail(alert.spiritId);
  };
  el('#p1Later').onclick = () => {
    el('#p1pop').classList.remove('on');
    showToast(t(model, 'laterState'));
  };
  el('#p1Mute').onclick = () => {
    el('#p1pop').classList.remove('on');
    store.acknowledge(alert.key);
    showToast(t(vm(), 'muteState'));
  };
  el('#p1pop').classList.add('on');
}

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
  ui.view = view;
  document.querySelectorAll<HTMLElement>('.view').forEach(section => {
    section.hidden = section.id !== `view-${view}`;
  });
  document.querySelectorAll<HTMLElement>('.tab').forEach(tab => {
    tab.classList.toggle('on', tab.dataset.view === view);
  });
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

let pendingApproval: { action: string; target: string; callback: () => void } | null = null;

function requireApproval(action: string, target: string, callback: () => void): void {
  if (currentRole === 'boss') {
    callback();
    addLog(action, target);
    return;
  }
  pendingApproval = { action, target, callback };
  el('#approvalContent').innerHTML = `<div class="approval-content">
    <div class="field"><label>${vm().lang === 'zh' ? '操作类型' : 'Action'}</label>${esc(action)}</div>
    <div class="field"><label>${vm().lang === 'zh' ? '操作对象' : 'Target'}</label>${esc(target)}</div>
    <div class="field"><label>${vm().lang === 'zh' ? '申请人' : 'Applicant'}</label>${currentRole === 'sales' ? '销售' : currentRole === 'warehouse' ? '仓管' : '财务'}</div>
  </div>`;
  el('#approvalMask').hidden = false;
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
  el('#entryDemo').addEventListener('click', () => {
    showToast(vm().lang === 'zh' ? '已加载演示数据' : 'Demo data loaded');
    el('#entryBar').style.display = 'none';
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
    // 审批：只有老板
    el('#approvalMask').style.display = isBoss ? '' : 'none';
  }

  el('#roleSelect').addEventListener('change', (event) => {
    applyRole((event.target as HTMLSelectElement).value as Role);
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
    const model = vm();
    const logs = getLogs();
    el('#logBody').innerHTML = logs.length === 0
      ? `<div class="dim" style="text-align:center;padding:20px">${model.lang === 'zh' ? '暂无操作记录' : 'No logs yet'}</div>`
      : logs.map(log => `<div class="log-item">
          <div class="log-time">${new Date(log.time).toLocaleString()}</div>
          <div class="log-action"><span class="log-user">${log.user}</span>${esc(log.action)}</div>
          <div class="log-detail">${esc(log.target)}${log.before ? ` · ${esc(log.before)} → ${esc(log.after ?? '')}` : ''}</div>
        </div>`).join('');
    el('#logPanel').hidden = false;
  });
  el('#logClose').addEventListener('click', () => {
    el('#logPanel').hidden = true;
  });

  el('#approvalApprove').addEventListener('click', () => {
    if (pendingApproval) {
      pendingApproval.callback();
      addLog(pendingApproval.action, pendingApproval.target, undefined, '已批准');
      showToast(vm().lang === 'zh' ? '已批准并执行' : 'Approved');
      pendingApproval = null;
    }
    el('#approvalMask').hidden = true;
  });
  el('#approvalReject').addEventListener('click', () => {
    if (pendingApproval) {
      addLog(pendingApproval.action, pendingApproval.target, undefined, '已拒绝');
      showToast(vm().lang === 'zh' ? '已拒绝' : 'Rejected');
      pendingApproval = null;
    }
    el('#approvalMask').hidden = true;
  });
  el('#approvalClose').addEventListener('click', () => {
    el('#approvalMask').hidden = true;
    pendingApproval = null;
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
  // 搜索框
  const search = el<HTMLInputElement>('#stockSearch');
  let searchTimer: number | null = null;
  search.addEventListener('input', () => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => { ui.q = search.value; ui.page = 1; renderAll(); }, 200);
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
  el('#compareBtn').addEventListener('click', () => {
    const model = vm();
    if (ui.compare.length < 2) {
      showToast(model.lang === 'zh' ? '至少选择 2 款酒' : 'Select at least 2');
      return;
    }
    renderPanel();
    showToast(`${t(model, 'compareTitle')} · ${ui.compare.length}`);
  });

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
    // 新的预警操作按钮
    const alertAct = (event.target as HTMLElement).closest<HTMLElement>('[data-alert-act]');
    if (alertAct) {
      const key = alertAct.dataset.alert;
      const act = alertAct.dataset.alertAct;
      if (!key) return;
      const alert = model.alerts.find(item => item.key === key);
      if (!alert) return;
      const product = productById(model, alert.spiritId);
      const name = product ? nameOf(product, model.lang) : alert.spiritId;
      if (act === 'transfer') {
        store.handleAlert(key, 'transfer', `一键调拨：${name}`);
        showToast(vm().lang === 'zh' ? `已生成调拨单：${name}` : `Transfer created: ${name}`);
      } else if (act === 'restock') {
        store.handleAlert(key, 'restock', `生成补货单：${name}`);
        showToast(vm().lang === 'zh' ? `已生成补货单：${name}` : `Restock order created: ${name}`);
      } else if (act === 'clearance') {
        store.handleAlert(key, 'clearance', `加入清货清单：${name}`);
        showToast(vm().lang === 'zh' ? `已加入清货清单：${name}` : `Added to clearance: ${name}`);
      } else if (act === 'threshold') {
        store.handleAlert(key, 'threshold', `修改阈值：${name}`);
        showToast(vm().lang === 'zh' ? `已打开阈值配置：${name}` : `Threshold config: ${name}`);
      } else if (act === 'ignore') {
        store.handleAlert(key, 'ignored', `忽略：${name}`);
        showToast(vm().lang === 'zh' ? `已忽略：${name}` : `Ignored: ${name}`);
      }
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

  ['topSearch', 'mktSearch'].forEach(id => {
    input(`#${id}`).addEventListener('input', event => {
      ui.q = (event.target as HTMLInputElement).value;
      input('#topSearch').value = ui.q;
      input('#mktSearch').value = ui.q;
      const model = vm();
      renderStock(model);
      renderTable(model);
      renderMarket(model);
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
  el('#newSoBtn').addEventListener('click', () => {
    // 快速创建一张待发货销售单，选第一个商品 + 客户
    const model = vm();
    const product = model.products[0];
    const cu = model.customers[0];
    if (!product) return showToast('NO_PRODUCT');
    if (!cu) return showToast('NO_CUSTOMER');
    store.addSalesOrder({
      customerId: cu.id,
      spiritId: product.id,
      warehouse: 'store',
      averageCostFenAtOrder: model.inventory.spirits[product.id]?.averageCostFen ?? product.referencePriceFen,
      cases: 1,
      bottles: 0,
      unitPriceFen: product.referencePriceFen
    });
    showToast(t(vm(), 'soCreate') + ' ✓');
  });
  el('#newCuBtn').addEventListener('click', () => {
    store.addCustomer({ nameZh: '新客户', nameEn: 'New Customer', phone: '', note: '' });
    showToast('OK');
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
  el('#recSubmit').addEventListener('click', submitRecord);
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
    if (!el('#productMask').hidden) {
      closeProductForm();
      return;
    }
    closeAll();
  });

  el('#deskTools').addEventListener('click', event => {
    const target = event.target as HTMLElement;
    const model = vm();
    if (target.id === 'helpBtn') {
      showToast(t(model, 'thBasis'));
    } else if (target.dataset.i18n === 'importBtn') {
      openImportDialog();
    } else if (target.dataset.i18n === 'exportBtn') {
      showToast(t(model, 'exportDone'));
    }
  });

  // ===== 批量导入 =====
  let importParsedRows: Array<{ row: string[]; status: 'ok' | 'dup' | 'err'; error?: string; product?: Product }> = [];

  function openImportDialog(): void {
    el('#importMask').hidden = false;
    el('#importPreviewStep').hidden = true;
    (el('#importFileInput') as HTMLInputElement).value = '';
    importParsedRows = [];
  }

  function closeImportDialog(): void {
    el('#importMask').hidden = true;
  }

  el('#importClose').addEventListener('click', closeImportDialog);
  el('#importCancelBtn').addEventListener('click', closeImportDialog);

  el('#importTemplateBtn').addEventListener('click', () => {
    const model = vm();
    const header = '酒品名称,品牌,品类(白酒/红酒/洋酒/啤酒),规格,每件瓶数,安全库存(瓶),参考售价(元),门店库存(瓶),仓库库存(瓶),在途库存(瓶),寄售库存(瓶)';
    const sample = '茅台飞天53度500ml,茅台,白酒,500ml · 53%vol,6,12,1499,24,48,0,0';
    const csv = header + '\n' + sample;
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = model.lang === 'zh' ? '醇藏库存导入模板.csv' : 'chuncang_import_template.csv';
    a.click();
    URL.revokeObjectURL(url);
    showToast(model.lang === 'zh' ? '模板已下载' : 'Template downloaded');
  });

  el('#importFileInput').addEventListener('change', (event) => {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = reader.result as string;
      parseImportCsv(text);
    };
    reader.readAsText(file, 'UTF-8');
  });

  function parseImportCsv(text: string): void {
    const model = vm();
    const lines = text.split(/\r?\n/).filter(l => l.trim());
    if (lines.length < 2) {
      showToast(model.lang === 'zh' ? '文件为空或格式不正确' : 'File is empty or invalid');
      return;
    }
    // 解析表头
    const header = lines[0]!.split(',').map(h => h.trim());
    const nameIdx = header.findIndex(h => /名称|name/i.test(h));
    const brandIdx = header.findIndex(h => /品牌|brand/i.test(h));
    const catIdx = header.findIndex(h => /品类|category|cat/i.test(h));
    const specIdx = header.findIndex(h => /规格|spec/i.test(h));
    const bpcIdx = header.findIndex(h => /每件瓶数|bottles.*case|bpc/i.test(h));
    const safetyIdx = header.findIndex(h => /安全库存|safety/i.test(h));
    const priceIdx = header.findIndex(h => /售价|price/i.test(h));
    const storeIdx = header.findIndex(h => /门店|store/i.test(h));
    const whIdx = header.findIndex(h => /仓库|warehouse/i.test(h));
    const transitIdx = header.findIndex(h => /在途|transit/i.test(h));
    const consignIdx = header.findIndex(h => /寄售|consign/i.test(h));

    if (nameIdx === -1) {
      showToast(model.lang === 'zh' ? '缺少"酒品名称"列' : 'Missing "name" column');
      return;
    }

    importParsedRows = [];
    const existingNames = new Set(model.products.map(p => p.nameZh.toLowerCase()));
    const catMap: Record<string, string> = { '白酒': 'baijiu', '红酒': 'wine', '洋酒': 'whisky', '啤酒': 'beer', 'baijiu': 'baijiu', 'wine': 'wine', 'whisky': 'whisky', 'beer': 'beer' };

    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i]!.split(',').map(c => c.trim());
      const name = cols[nameIdx] ?? '';
      const brand = cols[brandIdx] ?? '';
      const cat = catMap[(cols[catIdx] ?? '').toLowerCase()] ?? 'baijiu';
      const spec = cols[specIdx] ?? '';
      const bpc = parseInt(cols[bpcIdx] ?? '6') || 6;
      const safety = parseInt(cols[safetyIdx] ?? '6') || 6;
      const price = parseFloat(cols[priceIdx] ?? '0') || 0;
      const storeQty = parseInt(cols[storeIdx] ?? '0') || 0;
      const whQty = parseInt(cols[whIdx] ?? '0') || 0;
      const transitQty = parseInt(cols[transitIdx] ?? '0') || 0;
      const consignQty = parseInt(cols[consignIdx] ?? '0') || 0;

      let status: 'ok' | 'dup' | 'err' = 'ok';
      let error = '';
      if (!name) { status = 'err'; error = model.lang === 'zh' ? '名称为空' : 'Name is empty'; }
      else if (existingNames.has(name.toLowerCase())) { status = 'dup'; error = model.lang === 'zh' ? '已存在' : 'Duplicate'; }

      const product: Product = {
        id: `import_${Date.now()}_${i}`,
        nameZh: name,
        nameEn: name,
        category: cat as Product['category'],
        bottlesPerCase: bpc,
        referencePriceFen: Math.round(price * 100),
        safetyStockBottles: safety,
        brandZh: brand || undefined,
        brandEn: brand || undefined,
        spec: spec || undefined
      };

      importParsedRows.push({ row: cols, status, error, product });
    }

    renderImportPreview();
  }

  function renderImportPreview(): void {
    const model = vm();
    const okCount = importParsedRows.filter(r => r.status === 'ok').length;
    const dupCount = importParsedRows.filter(r => r.status === 'dup').length;
    const errCount = importParsedRows.filter(r => r.status === 'err').length;

    const summary = `<div style="margin-bottom:8px;font-size:12px">
      <span style="color:#4ea87a">✓ ${okCount} ${model.lang === 'zh' ? '条有效' : 'valid'}</span> ·
      <span style="color:#b8862f">⚠ ${dupCount} ${model.lang === 'zh' ? '条重复' : 'duplicates'}</span> ·
      <span style="color:#e15a4b">✗ ${errCount} ${model.lang === 'zh' ? '条错误' : 'errors'}</span>
    </div>`;

    const rows = importParsedRows.slice(0, 20).map(r => {
      const cls = r.status === 'err' ? 'err' : r.status === 'dup' ? 'dup' : 'ok';
      const name = r.product?.nameZh ?? '';
      const brand = r.product?.brandZh ?? '';
      const cat = r.product?.category ?? '';
      const qty = (parseInt(r.row[7] ?? '0') || 0) + (parseInt(r.row[8] ?? '0') || 0);
      return `<tr class="${cls}">
        <td>${esc(name)}</td>
        <td>${esc(brand)}</td>
        <td>${esc(cat)}</td>
        <td class="r">${qty}</td>
        <td>${r.error ?? (r.status === 'ok' ? '✓' : '')}</td>
      </tr>`;
    }).join('');

    const more = importParsedRows.length > 20 ? `<div class="dim" style="margin-top:4px;font-size:11px">${model.lang === 'zh' ? `... 共 ${importParsedRows.length} 行，仅显示前 20 行` : `... ${importParsedRows.length} rows, showing first 20`}</div>` : '';

    el('#importPreviewBody').innerHTML = summary + `<table class="import-preview-table">
      <thead><tr><th>${model.lang === 'zh' ? '名称' : 'Name'}</th><th>${model.lang === 'zh' ? '品牌' : 'Brand'}</th><th>${model.lang === 'zh' ? '品类' : 'Category'}</th><th class="r">${model.lang === 'zh' ? '总库存' : 'Total Qty'}</th><th>${model.lang === 'zh' ? '状态' : 'Status'}</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>` + more;

    el('#importPreviewStep').hidden = false;
    el('#importExportErrors').hidden = errCount === 0;
  }

  el('#importConfirmBtn').addEventListener('click', () => {
    const model = vm();
    const okRows = importParsedRows.filter(r => r.status === 'ok');
    if (okRows.length === 0) {
      showToast(model.lang === 'zh' ? '没有可导入的数据' : 'No valid data to import');
      return;
    }
    const products = okRows.flatMap(row => row.product ? [row.product] : []);
    store.importProducts(products);
    const entries: LedgerEntry[] = [];
    const now = Date.now();
    for (const row of okRows) {
      if (!row.product) continue;
      const quantities = [
        ['store', 7],
        ['warehouse', 8],
        ['transit', 9],
        ['consignment', 10]
      ] as const;
      for (const [warehouse, column] of quantities) {
        const bottles = Number(row.row[column] ?? 0);
        if (!Number.isInteger(bottles) || bottles <= 0) continue;
        const result = receiveStock(store.inventory(), row.product, {
          warehouse,
          cases: 0,
          bottles,
          unitCostFen: row.product.referencePriceFen,
          note: model.lang === 'zh' ? '批量导入期初库存' : 'Imported opening stock'
        }, { now, nextId: () => store.nextId() });
        if (result.ok) entries.push(...result.value);
      }
    }
    if (entries.length > 0) store.commit(entries);
    const importedBottles = entries.reduce((sum, entry) => sum + entry.bottlesDelta, 0);
    addLog(model.lang === 'zh' ? '批量导入库存' : 'Import inventory', `${products.length} 款酒品`, undefined, `${importedBottles} 瓶`);
    showToast(model.lang === 'zh' ? `已导入 ${products.length} 款酒品、${importedBottles} 瓶库存` : `Imported ${products.length} products and ${importedBottles} bottles`);
    closeImportDialog();
    renderAll();
  });

  el('#importExportErrors').addEventListener('click', () => {
    const model = vm();
    const errRows = importParsedRows.filter(r => r.status !== 'ok');
    const csv = '行号,名称,错误原因\n' + errRows.map((r, i) => `${i + 2},${r.product?.nameZh ?? ''},${r.error ?? ''}`).join('\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = model.lang === 'zh' ? '导入错误行.csv' : 'import_errors.csv';
    a.click();
    URL.revokeObjectURL(url);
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
    // 用条码匹配商品ID或名称
    const product = model.products.find(p =>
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
      captureBtn.textContent = vm().lang === 'zh' ? '拍照识别' : 'Capture';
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
      <div style="font-size:12px;margin-bottom:8px;color:var(--dim)">${model.lang === 'zh' ? '请手动输入识别结果（拍照识别需后端OCR支持）' : 'Input recognition manually (OCR requires backend)'}</div>
      <input type="text" id="photoName" placeholder="${model.lang === 'zh' ? '酒品名称' : 'Product name'}" style="width:100%;padding:8px;margin-bottom:8px;border:1px solid var(--line);border-radius:4px;background:transparent;color:var(--fg);">
      <input type="number" id="photoQty" placeholder="${model.lang === 'zh' ? '数量' : 'Quantity'}" style="width:100%;padding:8px;margin-bottom:8px;border:1px solid var(--line);border-radius:4px;background:transparent;color:var(--fg);">
      <button class="btn-primary" id="photoAddBtn" style="width:100%">${model.lang === 'zh' ? '添加入库单' : 'Add to inbound'}</button>
    `;
    container.appendChild(form);
    document.getElementById('photoAddBtn')!.addEventListener('click', () => {
      const name = (document.getElementById('photoName') as HTMLInputElement).value.trim();
      const qty = parseInt((document.getElementById('photoQty') as HTMLInputElement).value, 10);
      if (!name || !qty) {
        showToast(model.lang === 'zh' ? '请输入名称和数量' : 'Enter name and quantity');
        return;
      }
      // 匹配商品
      const product = model.products.find(p => p.nameZh.includes(name) || nameOf(p, model.lang).includes(name));
      if (product) {
        showToast(model.lang === 'zh' ? `已匹配: ${nameOf(product, model.lang)}` : `Matched: ${nameOf(product, model.lang)}`);
        // 打开记一笔弹窗
        el('#photoMask').hidden = true;
        openRecord('in', product.id);
        input('#recCase').value = '0';
        input('#recBottle').value = String(qty);
        syncRecord(false);
      } else {
        showToast(model.lang === 'zh' ? '未找到匹配商品' : 'No match found');
      }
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

  // ===== 预警处理/忽略 =====
  document.addEventListener('click', event => {
    const btn = (event.target as HTMLElement).closest<HTMLElement>('[data-alert-act]');
    if (!btn) return;
    const act = btn.dataset.alertAct!;
    const key = btn.dataset.alert!;
    if (act === 'handle') store.handleAlert(key, 'handled', '已处理', 'user');
    else if (act === 'ignore') store.handleAlert(key, 'ignored', '忽略', 'user');
  });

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
    const newFen = intOf(input('#priceNew'));
    if (!ui.priceSpiritId) return;
    store.updateProduct(ui.priceSpiritId, { referencePriceFen: newFen });
    showToast(vm().lang === 'zh' ? '售价已更新' : 'Price updated');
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
  if (action === 'edit') {
    store.updateCustomer(cuId, { nameZh: '已编辑', note: '更新于 ' + new Date().toLocaleString() });
  } else if (action === 'del') {
    if (!confirm('删除客户？')) return;
    store.deleteCustomer(cuId);
  }
  void model;
}

store.subscribe(renderAll);

bind();
renderAll();
if (corrupted) showToast(t(vm(), 'storageCorrupted'));
window.setTimeout(maybeShowP0, 600);
window.setTimeout(maybeShowP1, 2200);
