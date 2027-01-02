import type { InventoryAlert } from '../domain/alerts';
import { DEFAULT_ALERT_RULES, transferAdvice, type ResolvedAlertRule } from '../domain/alerts';
import { getStock } from '../domain/inventory-projector';
import { pendingBottlesBySpirit, pendingBottlesOf } from '../domain/sales-orders';
import { splitCaseBottles } from '../domain/quantity';
import type {
  Category,
  Inventory,
  LedgerEntry,
  Product,
  SpiritStock,
  WarehouseId
} from '../domain/models';
import { translate, type Lang } from './i18n';

export type StockStatus = 'low' | 'over' | 'slow' | 'ok';

export interface ViewModel {
  lang: Lang;
  products: readonly Product[];
  inventory: Inventory;
  entries: readonly LedgerEntry[];
  alerts: readonly InventoryAlert[];
  acknowledged: Readonly<Record<string, number>>;
  demandBottles: Readonly<Record<string, number>>;
  watch: readonly string[];
  series: Readonly<Record<string, readonly number[]>>;
  compare: readonly string[];
  customers: readonly import('../domain/models').Customer[];
  salesOrders: readonly import('../domain/models').SalesOrder[];
  giftCards: readonly import('../domain/models').GiftCard[];
  stocktakeTasks: readonly import('../domain/models').StocktakeTask[];
  stocktakeLines: readonly import('../domain/models').StocktakeLine[];
  alertHandles: Readonly<Record<string, import('../domain/models').AlertHandle[]>>;
  alertConfigs: readonly import('../domain/models').StoreAlertConfig[];
}

const WAREHOUSE_KEY: Record<WarehouseId, string> = {
  store: 'whStore',
  warehouse: 'whWarehouse',
  transit: 'whTransit',
  consignment: 'whConsign'
};

const ALERT_TITLE_KEY: Record<InventoryAlert['kind'], string> = {
  out: 'alertOut',
  low: 'alertLow',
  over: 'alertOver',
  slow: 'alertSlow',
  variance: 'alertVariance'
};

export const CATEGORY_KEY: Record<Category, string> = {
  baijiu: 'catBaijiu',
  wine: 'catWine',
  whisky: 'catWhisky',
  beer: 'catBeer'
};

export function t(vm: ViewModel, key: string, vars?: Record<string, string | number>): string {
  return translate(vm.lang, key, vars);
}

export function esc(value: unknown): string {
  return String(value).replace(/[&<>"]/g, char => {
    const map: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
    return map[char] ?? char;
  });
}

export function nameOf(product: Product, lang: Lang): string {
  return lang === 'zh' ? product.nameZh : product.nameEn;
}

export function brandOf(product: Product, lang: Lang): string {
  return (lang === 'zh' ? product.brandZh : product.brandEn) ?? '';
}

export function productById(vm: ViewModel, id: string): Product | undefined {
  return vm.products.find(product => product.id === id);
}

export function stockOf(vm: ViewModel, id: string): SpiritStock {
  return getStock(vm.inventory, id);
}

export function warehouseName(vm: ViewModel, id: WarehouseId): string {
  return t(vm, WAREHOUSE_KEY[id]);
}

export function qtyText(vm: ViewModel, bottles: number, product: Product): string {
  const split = splitCaseBottles(bottles, product.bottlesPerCase);
  const unit = (key: 'case' | 'bottle', count: number): string => {
    const base = t(vm, key);
    if (vm.lang !== 'en' || count === 1) return base;
    return base === 'btl' ? 'btls' : `${base}s`;
  };
  if (split.cases > 0 && split.bottles > 0) {
    return `${split.cases} ${unit('case', split.cases)} ${split.bottles} ${unit('bottle', split.bottles)}`;
  }
  if (split.cases > 0) return `${split.cases} ${unit('case', split.cases)}`;
  return `${split.bottles} ${unit('bottle', split.bottles)}`;
}

export function money(fen: number): string {
  const yuan = fen / 100;
  const fraction = Number.isInteger(yuan) ? 0 : 2;
  return `¥${yuan.toLocaleString('en-US', {
    minimumFractionDigits: fraction,
    maximumFractionDigits: 2
  })}`;
}

export function signedMoney(fen: number): string {
  return `${fen >= 0 ? '+' : '−'}${money(Math.abs(fen))}`;
}

export function pnlFen(vm: ViewModel, product: Product): number {
  const stock = stockOf(vm, product.id);
  return (product.referencePriceFen - stock.averageCostFen) * stock.totalBottles;
}

export function statusOf(vm: ViewModel, product: Product): StockStatus {
  let status: StockStatus = 'ok';
  for (const alert of vm.alerts) {
    if (alert.spiritId !== product.id) continue;
    if (alert.kind === 'out' || alert.kind === 'low') return 'low';
    if (alert.kind === 'over') status = 'over';
    else if (alert.kind === 'slow' && status === 'ok') status = 'slow';
  }
  return status;
}

export function activeAlerts(vm: ViewModel): InventoryAlert[] {
  // 新模型：alert.status 由 alertHandles 推导；老的 acknowledged 留作 legacy 兼容
  return vm.alerts.filter(alert => alert.status === 'open');
}

export function alertTitle(vm: ViewModel, alert: InventoryAlert): string {
  const product = productById(vm, alert.spiritId);
  const label = product ? nameOf(product, vm.lang) : alert.spiritId;
  return `${label} · ${t(vm, ALERT_TITLE_KEY[alert.kind])}`;
}

export function alertReason(vm: ViewModel, alert: InventoryAlert): string {
  const product = productById(vm, alert.spiritId);
  const stock = stockOf(vm, alert.spiritId);
  const name = product ? nameOf(product, vm.lang) : alert.spiritId;

  // 计算近14天日均销售
  const now = Date.now();
  const last14 = vm.entries
    .filter(e => e.spiritId === alert.spiritId && e.kind === 'out' && e.occurredAt >= now - 14 * 86_400_000)
    .reduce((s, e) => s + Math.abs(e.bottlesDelta), 0);
  const dailyAvg = Math.round(last14 / 14 * 10) / 10;

  // 门店库存
  const storeStock = stock.byWarehouse.store;
  // 仓库库存
  const warehouseStock = stock.byWarehouse.warehouse;

  if (alert.kind === 'out') {
    // 调拨建议不能超过来源仓可用量：不够的部分必须单列为采购缺口
    const need = Math.max(1, Math.ceil(Math.max(alert.thresholdBottles, dailyAvg * 7)));
    const advice = transferAdvice(need, warehouseStock);
    if (vm.lang === 'zh') {
      const head = `${name} 门店仅剩 ${storeStock} 瓶，近14天日均销售 ${dailyAvg} 瓶，需补 ${advice.needBottles} 瓶；仓库现有 ${warehouseStock} 瓶`;
      if (advice.transferBottles === 0) {
        return `${head}，没有可调拨的库存，${advice.gapBottles} 瓶缺口建议开采购补货单。`;
      }
      if (advice.gapBottles > 0) {
        return `${head}，可调拨 ${advice.transferBottles} 瓶，剩余 ${advice.gapBottles} 瓶缺口建议开采购补货单。`;
      }
      return `${head}，建议调拨 ${advice.transferBottles} 瓶。`;
    }
    const enHead = `${name}: ${storeStock} in store, avg ${dailyAvg}/day sold, needs ${advice.needBottles}; ${warehouseStock} in warehouse`;
    if (advice.transferBottles === 0) {
      return `${enHead}. Nothing to transfer — raise a purchase order for ${advice.gapBottles} bottles.`;
    }
    if (advice.gapBottles > 0) {
      return `${enHead}. Transfer ${advice.transferBottles} bottles, purchase ${advice.gapBottles} more.`;
    }
    return `${enHead}. Transfer ${advice.transferBottles} bottles.`;
  }
  if (alert.kind === 'low') {
    if (vm.lang === 'zh') {
      return `${name} 当前库存 ${alert.valueBottles} 瓶，低于安全线 ${alert.thresholdBottles} 瓶；近14天日均销售 ${dailyAvg} 瓶，建议补货 ${Math.max(alert.thresholdBottles - alert.valueBottles, dailyAvg * 14)} 瓶。`;
    }
    return `${name}: ${alert.valueBottles} bottles (safety: ${alert.thresholdBottles}); avg ${dailyAvg}/day. Restock ${Math.max(alert.thresholdBottles - alert.valueBottles, Math.round(dailyAvg * 14))} bottles.`;
  }
  if (alert.kind === 'over') {
    if (vm.lang === 'zh') {
      return `${name} 当前库存 ${alert.valueBottles} 瓶，超储线 ${alert.thresholdBottles} 瓶；近14天日均销售 ${dailyAvg} 瓶，建议促销清货或调拨至其他门店。`;
    }
    return `${name}: ${alert.valueBottles} bottles (overstock line: ${alert.thresholdBottles}); avg ${dailyAvg}/day. Consider clearance or transfer.`;
  }
  if (alert.kind === 'variance') {
    if (vm.lang === 'zh') {
      return `${name} 盘点差异 ${alert.valueBottles} 瓶，请复盘确认并查明原因。`;
    }
    return `${name}: variance of ${alert.valueBottles} bottles. Please recount and investigate.`;
  }
  // slow
  const daysSince = stock.lastOutboundAt ? Math.floor((now - stock.lastOutboundAt) / 86_400_000) : 999;
  if (vm.lang === 'zh') {
    return `${name} 已 ${daysSince} 天无出库，当前库存 ${alert.valueBottles} 瓶；建议加入清货清单或调整陈列位置。`;
  }
  return `${name}: no outbound for ${daysSince} days, ${alert.valueBottles} on hand. Consider clearance.`;
}

export function alertThresholdText(vm: ViewModel, alert: InventoryAlert): string {
  const product = productById(vm, alert.spiritId);
  const unit = t(vm, 'bottle');
  if (alert.kind === 'low') return `${t(vm, 'safety')} ${alert.thresholdBottles} ${unit}`;
  if (alert.kind === 'out') return `${t(vm, 'demandLabel')} ${alert.thresholdBottles} ${unit}`;
  if (alert.kind === 'variance') {
    return `${t(vm, 'threshold')} ${product ? product.bottlesPerCase * 3 : alert.thresholdBottles} ${unit}`;
  }
  if (alert.kind === 'over') return `${t(vm, 'threshold')} ${alert.thresholdBottles} ${unit}`;
  return vm.lang === 'zh' ? '30 天无出库' : '30 days without outbound';
}

export function shortDate(vm: ViewModel, timestamp: number): string {
  return new Date(timestamp).toLocaleDateString(vm.lang === 'zh' ? 'zh-CN' : 'en-US', {
    month: '2-digit',
    day: '2-digit'
  });
}

export function shortTime(vm: ViewModel, timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString(vm.lang === 'zh' ? 'zh-CN' : 'en-US', {
    hour: '2-digit',
    minute: '2-digit'
  });
}

function sparkline(values: readonly number[], width: number, height: number): string {
  const data = values.slice(-7);
  if (data.length < 2) return '';
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const points = data.map((value, index) => {
    const x = (index / (data.length - 1)) * width;
    const y = height - 3 - ((value - min) / span) * (height - 6);
    return [x, y] as const;
  });
  const line = points
    .map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`)
    .join(' ');
  const rising = (data[data.length - 1] ?? 0) >= (data[0] ?? 0);
  const color = rising ? '#e15a4b' : '#4ea87a';
  const last = points[points.length - 1]!;
  return `<svg class="spark" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" width="${width}" height="${height}" aria-hidden="true">
    <path d="${line} L ${width} ${height} L 0 ${height} Z" fill="${color}" opacity=".10"/>
    <path d="${line}" fill="none" stroke="${color}" stroke-width="1.4"/>
    <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="1.8" fill="${color}"/>
  </svg>`;
}

function chartBody(
  vm: ViewModel,
  values: readonly number[],
  width: number,
  height: number,
  uid: string,
  table: boolean,
  costFen?: number,
  alertMarkers?: ReadonlyArray<{ createdAt: number; level: string }>
): string {
  if (table) {
    const step = Math.max(1, Math.ceil(values.length / 6));
    const rows: string[] = [];
    for (let index = 0; index < values.length; index += step) {
      const value = values[index] ?? 0;
      const label = index === values.length - 1
        ? (vm.lang === 'zh' ? '今日' : 'Today')
        : `D-${values.length - 1 - index}`;
      rows.push(`<div class="p-row"><span>${label}</span><b>${money(value)}</b></div>`);
    }
    return `<div class="p-rows">${rows.join('')}</div>`;
  }

  const pad = 4;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const points = values.map((value, index) => {
    const x = pad + (index / Math.max(1, values.length - 1)) * (width - pad * 2);
    const y = height - pad - ((value - min) / span) * (height - pad * 2);
    return [x, y] as const;
  });
  const line = points
    .map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`)
    .join(' ');
  const rising = (values[values.length - 1] ?? 0) >= (values[0] ?? 0);
  const color = rising ? '#e15a4b' : '#4ea87a';
  const last = points[points.length - 1]!;
  const gradientId = `g${uid.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  // 持仓成本线：虚线叠加，标注成本
  let costSvg = '';
  if (costFen !== undefined && costFen > 0) {
    const cy = height - pad - ((costFen - min) / span) * (height - pad * 2);
    if (cy >= pad && cy <= height - pad) {
      costSvg = `<line x1="${pad}" y1="${cy.toFixed(1)}" x2="${width - pad}" y2="${cy.toFixed(1)}" stroke="#9a7b3a" stroke-width="1" stroke-dasharray="3 3"/>` +
        `<text x="${width - pad}" y="${(cy - 3).toFixed(1)}" fill="#9a7b3a" font-size="8" text-anchor="end">${vm.lang === 'zh' ? '成本' : 'Cost'}</text>`;
    }
  }
  // 预警事件标记：按发生日映射到横轴，竖线 + 节点，颜色区分等级
  let markerSvg = '';
  if (alertMarkers && alertMarkers.length) {
    const now = Date.now();
    const day = 86_400_000;
    const parts: string[] = [];
    for (const marker of alertMarkers) {
      const daysAgo = Math.floor((now - marker.createdAt) / day);
      if (daysAgo < 0 || daysAgo >= values.length) continue;
      const point = points[values.length - 1 - daysAgo];
      if (!point) continue;
      const mc = marker.level === 'P0' ? '#e15a4b' : marker.level === 'P1' ? '#b8862f' : '#8a7a63';
      parts.push(`<line x1="${point[0].toFixed(1)}" y1="${pad}" x2="${point[0].toFixed(1)}" y2="${height - pad}" stroke="${mc}" stroke-width="1" stroke-dasharray="2 2" opacity=".55"/>` +
        `<circle cx="${point[0].toFixed(1)}" cy="${point[1].toFixed(1)}" r="2.6" fill="${mc}" stroke="#fff" stroke-width="0.8"/>`);
    }
    markerSvg = parts.join('');
  }

  return `<svg viewBox="0 0 ${width} ${height}" style="width:100%;height:${height}px" aria-hidden="true">
    <defs><linearGradient id="${gradientId}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${color}" stop-opacity=".26"/><stop offset="1" stop-color="${color}" stop-opacity="0"/>
    </linearGradient></defs>
    <path d="${line} L ${width - pad} ${height} L ${pad} ${height} Z" fill="url(#${gradientId})"/>
    <path d="${line}" fill="none" stroke="${color}" stroke-width="1.5"/>
    ${costSvg}
    ${markerSvg}
    <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="2.4" fill="${color}"/>
    <text x="${pad}" y="${height - 2}" fill="#7d6d57" font-size="8">${money(min)}</text>
    <text x="${width - pad}" y="10" fill="#7d6d57" font-size="8" text-anchor="end">${money(max)}</text>
  </svg>`;
}

export function summaryBar(vm: ViewModel): { count: number; level: string; p0: boolean } {
  const open = activeAlerts(vm);
  const p0 = open.some(alert => alert.level === 'P0');
  const level = p0 ? 'P0' : open.some(alert => alert.level === 'P1') ? 'P1' : open.length ? 'P2' : '—';
  return { count: open.length, level, p0 };
}

export function kpiHtml(vm: ViewModel): string {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayMs = today.getTime();
  const tomorrowMs = todayMs + 86_400_000;

  // 今日入库瓶数
  const todayIn = vm.entries
    .filter(e => e.kind === 'in' && e.occurredAt >= todayMs && e.occurredAt < tomorrowMs)
    .reduce((s, e) => s + e.bottlesDelta, 0);
  // 今日出库瓶数
  const todayOut = vm.entries
    .filter(e => e.kind === 'out' && e.occurredAt >= todayMs && e.occurredAt < tomorrowMs)
    .reduce((s, e) => s + Math.abs(e.bottlesDelta), 0);
  // 待发货订单数
  const pendingOrders = vm.salesOrders.filter(o => o.status === 'pending').length;
  // 缺货款数
  const outCount = vm.products.filter(p => statusOf(vm, p) === 'low').length;
  // 超储款数
  const overCount = vm.products.filter(p => statusOf(vm, p) === 'over').length;
  // 滞销款数
  const slowCount = vm.products.filter(p => statusOf(vm, p) === 'slow').length;
  // 盘点差异（最近7天有差异的条目）
  const varianceCount = vm.entries
    .filter(e => e.kind === 'stocktake' && e.occurredAt >= Date.now() - 7 * 86_400_000 && e.bottlesDelta !== 0)
    .length;

  // 总库存成本
  const totalCostFen = vm.products.reduce((sum, p) => {
    const stock = stockOf(vm, p.id);
    return sum + stock.totalBottles * p.referencePriceFen;
  }, 0);
  const totalCostWan = (totalCostFen / 100 / 10000).toFixed(1);

  // 总盈亏（所有销售订单毛利）
  const totalProfitFen = vm.salesOrders.reduce((sum, o) => sum + o.grossProfitFen, 0);
  const totalProfitWan = (totalProfitFen / 100 / 10000).toFixed(1);

  const items: Array<{ key: string; value: string; unit: string; cls?: string; sub?: string }> = [
    { key: 'kpiTodayIn', value: String(todayIn), unit: t(vm, 'bottle'), cls: 'up' },
    { key: 'kpiTodayOut', value: String(todayOut), unit: t(vm, 'bottle'), cls: 'down' },
    { key: 'kpiPending', value: String(pendingOrders), unit: vm.lang === 'zh' ? '单' : 'orders' },
    { key: 'kpiOutStock', value: String(outCount), unit: vm.lang === 'zh' ? '款' : 'skus', cls: outCount > 0 ? 'down' : '' },
    { key: 'kpiOverStock', value: String(overCount), unit: vm.lang === 'zh' ? '款' : 'skus', cls: overCount > 0 ? 'down' : '' },
    { key: 'kpiSlowStock', value: String(slowCount), unit: vm.lang === 'zh' ? '款' : 'skus', cls: slowCount > 0 ? 'down' : '' },
    { key: 'kpiVariance', value: String(varianceCount), unit: vm.lang === 'zh' ? '条' : 'entries', cls: varianceCount > 0 ? 'down' : '' },
    { key: 'kpiTotalCost', value: totalCostWan, unit: vm.lang === 'zh' ? '万' : 'w', cls: '' },
    { key: 'kpiTotalProfit', value: totalProfitWan, unit: vm.lang === 'zh' ? '万' : 'w', cls: totalProfitFen >= 0 ? 'up' : 'down' }
  ];

  return items
    .map(item => `<div class="kpi">
      <label>${t(vm, item.key)}</label>
      <div class="v ${item.cls ?? ''}">${item.value}<small>${item.unit}</small></div>
    </div>`)
    .join('');
}

/** 今天最该处理的 3 件事 */
export function todayTop3Html(vm: ViewModel): string {
  const actions: Array<{ label: string; detail: string; level: string; alertKey?: string }> = [];

  // 1. P0 预警优先
  const p0Alerts = activeAlerts(vm).filter(a => a.level === 'P0');
  for (const alert of p0Alerts.slice(0, 1)) {
    const product = productById(vm, alert.spiritId);
    const name = product ? nameOf(product, vm.lang) : alert.spiritId;
    actions.push({
      label: vm.lang === 'zh' ? `缺货补货：${name}` : `Restock: ${name}`,
      detail: alertReason(vm, alert),
      level: 'P0',
      alertKey: alert.key
    });
  }

  // 2. P1 预警
  if (actions.length < 3) {
    const p1Alerts = activeAlerts(vm).filter(a => a.level === 'P1');
    for (const alert of p1Alerts) {
      if (actions.length >= 3) break;
      const product = productById(vm, alert.spiritId);
      const name = product ? nameOf(product, vm.lang) : alert.spiritId;
      actions.push({
        label: vm.lang === 'zh' ? `库存不足：${name}` : `Low stock: ${name}`,
        detail: alertReason(vm, alert),
        level: 'P1',
        alertKey: alert.key
      });
    }
  }

  // 3. 待发货订单
  if (actions.length < 3) {
    const pending = vm.salesOrders.filter(o => o.status === 'pending');
    if (pending.length > 0) {
      actions.push({
        label: vm.lang === 'zh' ? `发货：${pending.length} 笔待发货订单` : `Ship ${pending.length} pending orders`,
        detail: vm.lang === 'zh' ? '及时发货，避免客户投诉' : 'Ship on time to avoid complaints',
        level: 'P1'
      });
    }
  }

  // 4. 滞销提醒
  if (actions.length < 3) {
    const slowAlerts = activeAlerts(vm).filter(a => a.kind === 'slow');
    if (slowAlerts.length > 0) {
      const names = slowAlerts.slice(0, 3).map(a => {
        const p = productById(vm, a.spiritId);
        return p ? nameOf(p, vm.lang) : a.spiritId;
      }).join('、');
      actions.push({
        label: vm.lang === 'zh' ? `清货：${slowAlerts.length} 款滞销` : `Clear ${slowAlerts.length} stale items`,
        detail: names,
        level: 'P2'
      });
    }
  }

  if (actions.length === 0) {
    return `<div class="today-empty">${vm.lang === 'zh' ? '今日无紧急事项，库存状态良好' : 'No urgent items today. Inventory looks good.'}</div>`;
  }

  return `<div class="today-top3">
    <div class="today-head">${vm.lang === 'zh' ? '今天最该处理的 3 件事' : 'Top 3 priorities today'}</div>
    ${actions.map((a, i) => `
      <div class="today-item level-${a.level.toLowerCase()}" ${a.alertKey ? `data-alert="${a.alertKey}"` : ''}>
        <span class="today-num">${i + 1}</span>
        <div class="today-content">
          <div class="today-label">${esc(a.label)}</div>
          <div class="today-detail">${esc(a.detail)}</div>
        </div>
      </div>
    `).join('')}
  </div>`;
}

/** 实际可售库存 = 账面库存 - 订单预留 - 待发货 */
export function sellableStockHtml(vm: ViewModel): string {
  const totalBottles = vm.inventory.totalBottles;
  // 待发货订单占用的库存（由销售单派生，同一批货只在这里扣一次）
  const reservedBottles = Object.values(pendingBottlesBySpirit(vm.salesOrders, vm.products))
    .reduce((sum, count) => sum + count, 0);
  const sellable = totalBottles - reservedBottles;

  return `<div class="sellable-stock">
    <div class="sellable-title">${vm.lang === 'zh' ? '实际可售库存' : 'Sellable Stock'}</div>
    <div class="sellable-formula">
      <div class="sellable-item"><span class="num">${totalBottles.toLocaleString()}</span><span class="lbl">${vm.lang === 'zh' ? '账面库存' : 'On Hand'}</span></div>
      <span class="sellable-op">−</span>
      <div class="sellable-item"><span class="num">${reservedBottles.toLocaleString()}</span><span class="lbl">${vm.lang === 'zh' ? '订单预留' : 'Reserved'}</span></div>
      <span class="sellable-op">=</span>
      <div class="sellable-item highlight"><span class="num">${sellable.toLocaleString()}</span><span class="lbl">${vm.lang === 'zh' ? '实际可售' : 'Sellable'}</span></div>
    </div>
  </div>`;
}

export function stockCardHtml(vm: ViewModel, product: Product): string {
  const stock = stockOf(vm, product.id);
  const status = statusOf(vm, product);
  const series = vm.series[product.id] ?? [];
  const pnl = pnlFen(vm, product);
  const pending = pendingBottlesOf(vm.salesOrders, vm.products, product.id);
  return `<div class="card" data-sp="${product.id}">
    <div class="card-top">
      <div style="min-width:0;flex:1">
        <div class="c-name ellipsis">${esc(nameOf(product, vm.lang))}</div>
        <div class="c-sub">${esc(brandOf(product, vm.lang))} · ${esc(product.spec ?? '')}</div>
      </div>
      <span class="tag ${status}">${t(vm, status)}</span>
    </div>
    <div class="c-qty">
      <span class="big mono">${qtyText(vm, stock.totalBottles, product)}</span>
      <span class="unit">${t(vm, 'stockAfter')}</span>
      ${sparkline(series, 78, 30)}
    </div>
    ${pending > 0 ? `<div class="c-sub" style="margin-top:4px">${t(vm, 'pendingShip')} ${qtyText(vm, pending, product)} · ${t(vm, 'sellableQty')} ${qtyText(vm, stock.totalBottles - pending, product)}</div>` : ''}
    <div class="c-foot">
      <span>${t(vm, 'holdCost')} <b>${money(stock.averageCostFen)}</b></span>
      <span>${t(vm, 'priceNow')} <b>${money(product.referencePriceFen)}</b></span>
      <span class="pl ${pnl >= 0 ? 'up' : 'down'}">${signedMoney(pnl)}</span>
    </div>
    <div class="card-acts noprint">
      <button class="btn-ghost sm" data-sp-act="history" data-sp="${product.id}">${t(vm, 'spHistory')}</button>
      <button class="btn-ghost sm" data-sp-act="price" data-sp="${product.id}">${t(vm, 'spPrice')}</button>
    </div>
  </div>`;
}

export function tableRowHtml(vm: ViewModel, product: Product, selected: boolean): string {
  const stock = stockOf(vm, product.id);
  const status = statusOf(vm, product);
  const pnl = pnlFen(vm, product);
  const pending = pendingBottlesOf(vm.salesOrders, vm.products, product.id);
  const warehouses = (['store', 'warehouse', 'transit', 'consignment'] as WarehouseId[])
    .filter(id => (id === 'transit' ? stock.inTransit : stock.byWarehouse[id]) > 0)
    .map(id => warehouseName(vm, id))
    .join(' · ');
  const checked = vm.compare.includes(product.id) ? 'checked' : '';
  const catZh: Record<string, string> = { baijiu: '白酒', wine: '红酒', whisky: '洋酒', beer: '啤酒' };
  const brand = brandOf(product, vm.lang);
  return `<tr data-sp="${product.id}" class="${selected ? 'sel' : ''}">
    <td><input type="checkbox" class="chk" data-cmp="${product.id}" ${checked}></td>
    <td style="font-size:11px;color:var(--muted)">${catZh[product.category] ?? product.category}</td>
    <td><div class="t-name">${esc(nameOf(product, vm.lang))}</div><div class="t-sub" style="font-size:10px;color:var(--muted)">${esc(product.spec ?? '')}</div></td>
    <td style="font-size:11px">${esc(brand)}</td>
    <td style="font-size:11px;color:var(--muted)">${warehouses || warehouseName(vm, 'warehouse')}</td>
    <td class="r">${qtyText(vm, stock.totalBottles, product)}${pending > 0 ? `<div style="font-size:10px;color:var(--muted)">${t(vm, 'pendingShip')} ${qtyText(vm, pending, product)}</div>` : ''}</td>
    <td class="r">${money(stock.averageCostFen)}</td>
    <td class="r">${money(product.referencePriceFen)}</td>
    <td class="r"><span class="${pnl > 0 ? 'up' : pnl < 0 ? 'down' : 'flat'}">${signedMoney(pnl)}</span></td>
    <td><span class="tag ${status}">${t(vm, status)}</span></td>
    <td class="row-acts noprint">
      <button class="btn-ghost sm" data-sp-act="history" data-sp="${product.id}" title="${t(vm, 'spHistory')}">${t(vm, 'spHistory')}</button>
      <button class="btn-ghost sm" data-sp-act="price" data-sp="${product.id}" title="${t(vm, 'spPrice')}">${t(vm, 'spPrice')}</button>
    </td>
  </tr>`;
}

export function alertCardHtml(vm: ViewModel, alert: InventoryAlert, done: boolean): string {
  const time = `${shortDate(vm, alert.createdAt)} ${shortTime(vm, alert.createdAt)}`;
  const actions = done
    ? `<span class="a-done">${t(vm, 'done')}</span>`
    : `<button data-act="view" data-id="${alert.key}">${t(vm, 'viewDetail')}</button>
       <button data-act="later" data-id="${alert.key}">${t(vm, 'later')}</button>
       <button class="mute" data-act="mute" data-id="${alert.key}">${t(vm, 'mute')}</button>`;
  return `<div class="alert-card ${alert.level.toLowerCase()}" data-alert="${alert.key}">
    <div class="a-head">
      <span class="badge ${alert.level.toLowerCase()}">${alert.level}</span>
      <span class="a-title">${esc(alertTitle(vm, alert))}</span>
      <span class="a-time">${time}</span>
    </div>
    <div class="a-reason">${esc(alertReason(vm, alert))}</div>
    <div class="a-meta">
      <span>${t(vm, 'autoTh')} ${alertThresholdText(vm, alert)}</span>
      <span>${t(vm, 'alertScope')}</span>
      <span>${t(vm, 'source')}</span>
    </div>
    <div class="a-act">${actions}</div>
  </div>`;
}

export function marketRowHtml(vm: ViewModel, product: Product): string {
  const series = vm.series[product.id] ?? [];
  const change = series.length > 1
    ? (((series[series.length - 1] ?? 0) - (series[series.length - 2] ?? 0)) /
        Math.max(1, series[series.length - 2] ?? 1)) * 100
    : 0;
  const cls = change > 0 ? 'up' : change < 0 ? 'down' : 'flat';
  return `<div class="mkt" data-mkt="${product.id}">
    <div class="info">
      <div class="nm ellipsis">${esc(nameOf(product, vm.lang))}</div>
      <div class="mt">${esc(brandOf(product, vm.lang))} · ${esc(product.spec ?? '')}</div>
    </div>
    ${sparkline(series, 56, 26)}
    <div class="px">
      <div class="p">${money(product.referencePriceFen)}</div>
      <div class="ch ${cls}">${change > 0 ? '+' : ''}${change.toFixed(1)}%</div>
    </div>
  </div>`;
}

function flowKind(vm: ViewModel, entry: LedgerEntry): { cls: string; label: string; name: string } {
  switch (entry.kind) {
    case 'in':
      return { cls: 'in', label: t(vm, 'flowIn'), name: t(vm, 'flowIn') };
    case 'out':
      return { cls: 'out', label: t(vm, 'flowOut'), name: t(vm, 'flowOut') };
    case 'gift-out':
      return { cls: 'out', label: t(vm, 'flowGiftOut'), name: t(vm, 'flowGiftOut') };
    case 'gift-redeem':
      return { cls: 'out', label: t(vm, 'flowGiftRedeem'), name: t(vm, 'flowGiftRedeem') };
    case 'transfer-out':
      return { cls: 'mv', label: t(vm, 'flowMoveOut'), name: t(vm, 'flowMoveOut') };
    case 'transfer-in':
      return { cls: 'mv', label: t(vm, 'flowMoveIn'), name: t(vm, 'flowMoveIn') };
    case 'stocktake':
      return { cls: 'ck', label: t(vm, 'flowCheck'), name: t(vm, 'flowCheck') };
    case 'loss':
      return { cls: 'ck', label: t(vm, 'flowLoss'), name: t(vm, 'flowLoss') };
    case 'undo':
      return { cls: 'ck', label: t(vm, 'flowUndo'), name: t(vm, 'flowUndo') };
    default:
      return { cls: 'ck', label: t(vm, 'flowReversal'), name: t(vm, 'flowReversal') };
  }
}

export function detailHtml(vm: ViewModel, product: Product, mobile: boolean, range: number, tableMode: boolean): string {
  const stock = stockOf(vm, product.id);
  const status = statusOf(vm, product);
  const pnl = pnlFen(vm, product);
  const watched = vm.watch.includes(product.id);
  const series = (vm.series[product.id] ?? []).slice(-range);
  const flows = vm.entries
    .filter(entry => entry.spiritId === product.id)
    .slice()
    .sort((a, b) => b.occurredAt - a.occurredAt)
    .slice(0, 6);
  const channels = [
    { label: vm.lang === 'zh' ? '一批商' : 'Wholesaler A', factor: 0.97 },
    { label: vm.lang === 'zh' ? '二批商' : 'Wholesaler B', factor: 1.0 },
    { label: vm.lang === 'zh' ? '电商自营' : 'E-commerce', factor: 1.12 },
    { label: vm.lang === 'zh' ? '线下门店' : 'Offline store', factor: 0.93 }
  ]
    .map(channel => ({ ...channel, price: Math.round(product.referencePriceFen * channel.factor) }))
    .sort((a, b) => a.price - b.price);
  const productAlerts = vm.alerts
    .filter(alert => alert.spiritId === product.id)
    .map(alert => ({ createdAt: alert.createdAt, level: alert.level }));
  const ranges = [30, 90, 360];
  const pending = pendingBottlesOf(vm.salesOrders, vm.products, product.id);
  const rows: Array<[string, string]> = [
    [t(vm, 'stockAfter'), qtyText(vm, stock.totalBottles, product)],
    ...(pending > 0
      ? ([
          [t(vm, 'pendingShip'), qtyText(vm, pending, product)],
          [t(vm, 'sellableQty'), qtyText(vm, stock.totalBottles - pending, product)]
        ] as Array<[string, string]>)
      : []),
    ...(stock.inTransit > 0 ? ([[t(vm, 'whTransit'), qtyText(vm, stock.inTransit, product)]] as Array<[string, string]>) : []),
    [t(vm, 'holdCost'), money(stock.averageCostFen)],
    [t(vm, 'priceNow'), money(product.referencePriceFen)],
    [t(vm, 'pnl'), signedMoney(pnl)],
    [t(vm, 'safety'), qtyText(vm, product.safetyStockBottles, product)],
    [t(vm, 'autoTh'), t(vm, 'thBasis')]
  ];
  const compareRows = vm.compare
    .filter(id => id !== product.id)
    .map(id => productById(vm, id))
    .filter((item): item is Product => !!item)
    .map(item => {
      const itemStock = stockOf(vm, item.id);
      return `<div class="compare-row"><span>${esc(nameOf(item, vm.lang))}</span><span>${money(itemStock.averageCostFen)}</span><span>${money(item.referencePriceFen)}</span></div>`;
    })
    .join('');

  return `
    <div class="p-title">${esc(nameOf(product, vm.lang))}<button class="fav-btn ${watched ? 'on' : ''}" data-fav-toggle="${product.id}">${watched ? (vm.lang === 'zh' ? '已关注' : 'Watched') : (vm.lang === 'zh' ? '关注' : 'Watch')}</button></div>
    <div class="p-sub">${esc(brandOf(product, vm.lang))} · ${esc(product.spec ?? '')} · <span class="tag ${status}" style="vertical-align:1px">${t(vm, status)}</span></div>
    <div class="p-block">
      <div class="p-rows">${rows.map(([key, value]) => `<div class="p-row"><span>${esc(key)}</span><b>${value}</b></div>`).join('')}</div>
    </div>
    <div class="p-block">
      <h4>${t(vm, 'chart')} · ${range} ${vm.lang === 'zh' ? '日' : 'D'}
        <span class="rng">
          ${ranges.map(item => `<button data-range="${item}" class="${item === range ? 'on' : ''}">${item}${vm.lang === 'zh' ? '日' : 'D'}</button>`).join('')}
          <button data-chartmode="1" class="${tableMode ? 'on' : ''}">${t(vm, 'chartTable')}</button>
        </span>
      </h4>
      ${chartBody(vm, series, 300, 96, product.id + range, tableMode, stock.averageCostFen, productAlerts)}
    </div>
    <div class="p-block">
      <h4>${t(vm, 'chTitle')}</h4>
      ${channels.map((channel, index) => `<div class="ch ${index === 0 ? 'best' : ''}">
        <span class="ty">${esc(channel.label)}</span>${index === 0 ? `<span class="lo">${vm.lang === 'zh' ? '最低' : 'LOW'}</span>` : ''}
        <span class="pr">${money(channel.price)}</span>
      </div>`).join('')}
      <div class="hint" style="margin-top:6px">${t(vm, 'source')} · ${t(vm, 'updated')} ${shortTime(vm, Date.now())}</div>
    </div>
    <div class="p-block">
      <h4>${t(vm, 'flowTitle')}</h4>
      ${flows.length
        ? flows.map(entry => {
            const kind = flowKind(vm, entry);
            const price = entry.unitPriceFen ?? stock.averageCostFen;
            return `<div class="flow">
              <span class="ty ${kind.cls}">${kind.label}</span>
              <div class="ds"><div class="n">${kind.name}</div>
                <div class="s">${warehouseName(vm, entry.warehouse)} · ${shortDate(vm, entry.occurredAt)} · ${vm.lang === 'zh' ? '单价' : '@'} ${money(price)}</div></div>
              <span class="qty ${entry.bottlesDelta >= 0 ? 'up' : 'down'}">${entry.bottlesDelta >= 0 ? '+' : ''}${qtyText(vm, Math.abs(entry.bottlesDelta), product)}</span>
            </div>`;
          }).join('')
        : `<div class="hint">${t(vm, 'noFlow')}</div>`}
    </div>
    ${compareRows ? `<div class="p-block"><h4>${t(vm, 'compareTitle')} (${vm.compare.length})</h4>${compareRows}</div>` : ''}`;
}

export function sideAlertHtml(vm: ViewModel, alert: InventoryAlert): string {
  return `<div class="side-alert ${alert.level.toLowerCase()}" data-side-alert="${alert.key}">
    <span class="bar"></span>
    <div style="min-width:0">
      <div class="t ellipsis">${esc(alertTitle(vm, alert))}</div>
      <div class="m">${alert.level} · ${shortTime(vm, alert.createdAt)} · ${t(vm, 'alertScope')}</div>
    </div>
  </div>`;
}

export function navHtml(vm: ViewModel, current: string): string {
  const counts: Array<[string, string, number]> = [
    ['all', t(vm, 'all'), vm.products.length],
    ['store', t(vm, 'whStore'), vm.products.filter(product => stockOf(vm, product.id).byWarehouse.store > 0).length],
    ['warehouse', t(vm, 'whWarehouse'), vm.products.filter(product => stockOf(vm, product.id).byWarehouse.warehouse > 0).length],
    ['transit', t(vm, 'whTransit'), vm.products.filter(product => stockOf(vm, product.id).inTransit > 0).length],
    ['consignment', t(vm, 'whConsign'), vm.products.filter(product => stockOf(vm, product.id).byWarehouse.consignment > 0).length],
    ['todo', t(vm, 'needAction'), vm.products.filter(product => statusOf(vm, product) !== 'ok').length]
  ];
  return counts
    .map(([key, label, count]) => `<div class="nav-item ${current === key ? 'on' : ''}" data-nav="${key}"><span>${label}</span><span class="n">${count}</span></div>`)
    .join('');
}

export function favHtml(vm: ViewModel): string {
  return vm.watch
    .map(id => productById(vm, id))
    .filter((product): product is Product => !!product)
    .map(product => `<div class="nav-item" data-fav="${product.id}"><span class="ellipsis">${esc(nameOf(product, vm.lang))}</span><span class="n">${money(product.referencePriceFen)}</span></div>`)
    .join('');
}

export function policyHtml(vm: ViewModel): string {
  return ['1', '2', '3']
    .map(index => `<div class="policy-item" data-policy="${index}">
      <div class="policy-title">${t(vm, `policy${index}`)}</div>
      <div class="policy-meta">${t(vm, `policy${index}meta`)}</div>
      <div class="policy-detail" hidden>
        <pre class="policy-source">${t(vm, `policy${index}source`)}</pre>
        <span class="policy-demo-tag">${vm.lang === 'zh' ? '演示数据' : 'DEMO DATA'}</span>
      </div>
    </div>`)
    .join('');
}

export function recordOptionHtml(vm: ViewModel): string {
  return vm.products
    .map(product => `<option value="${product.id}">${esc(nameOf(product, vm.lang))} · ${esc(product.spec ?? '')}</option>`)
    .join('');
}

// ===== 销售单 / 报表 / 客户 / 提货卡 / 流水 =====

export function soHtml(vm: ViewModel, state: 'all' | 'pending' | 'shipped' | 'reversed', fromMs?: number, toMs?: number): string {
  let orders = vm.salesOrders.filter(o => state === 'all' || o.status === state);
  if (fromMs) orders = orders.filter(o => o.createdAt >= fromMs);
  if (toMs) orders = orders.filter(o => o.createdAt <= toMs);
  if (orders.length === 0) return `<div class="empty">${t(vm, 'repEmpty')}</div>`;
  return orders
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(order => {
      const product = productById(vm, order.spiritId);
      const cu = vm.customers.find(c => c.id === order.customerId);
      const name = product ? esc(nameOf(product, vm.lang)) : esc(order.spiritId);
      const cuName = cu ? esc(vm.lang === 'zh' ? cu.nameZh : cu.nameEn ?? cu.nameZh) : '—';
      const statusLabel =
        order.status === 'pending' ? t(vm, 'soPending')
        : order.status === 'shipped' ? t(vm, 'soShipped')
        : order.status === 'reversed' ? t(vm, 'soReversed')
        : t(vm, 'soCancelled');
      const statusCls = `st-${order.status}`;
      const qty = order.cases * (product?.bottlesPerCase ?? 6) + order.bottles;
      const rev = money(order.revenueFen);
      const profitSigned = signedMoney(order.grossProfitFen);
      const hasActions = order.status === 'pending' || order.status === 'shipped';
      const actions = hasActions
        ? order.status === 'pending'
          ? `<button class="btn-primary sm" data-so-act="ship" data-so="${order.id}">${t(vm, 'soShip')}</button>
             <button class="btn-ghost sm" data-so-act="cancel" data-so="${order.id}">${t(vm, 'soCancel')}</button>`
          : `<button class="btn-danger sm" data-so-act="reverse" data-so="${order.id}">${t(vm, 'soReverse')}</button>`
        : '';
      return `
        <div class="so-card" data-so="${order.id}">
          <div class="so-head">
            <div><span class="so-no">#${esc(order.orderNo ?? order.id)}</span><span class="st ${statusCls}">${statusLabel}</span></div>
            <div class="so-date">${shortDate(vm, order.createdAt)}</div>
          </div>
          <div class="so-body">
            <div class="so-line"><b>${name}</b><span class="dim">${esc(warehouseName(vm, order.warehouse))}</span></div>
            <div class="so-line"><span>${t(vm, 'soCustomer')}</span><span>${cuName}</span></div>
            <div class="so-line"><span>${t(vm, 'soPrice')}</span><span>${money(order.unitPriceFen)}</span><span class="dim">× ${qty} ${t(vm, 'bottle')}</span></div>
          </div>
          <div class="so-foot">
            <span><span class="dim">${t(vm, 'soRevenue')}</span>${rev}</span>
            <span><span class="dim">${t(vm, 'soProfit')}</span>${profitSigned}</span>
            <div class="so-actions">${actions}</div>
          </div>
        </div>`;
    })
    .join('');
}

export function reportHtml(vm: ViewModel, rows: readonly import('../domain/report-projector').ReportRow[]): string {
  if (rows.length === 0) return `<div class="empty">${t(vm, 'repEmpty')}</div>`;
  const periodLabel = vm.lang === 'zh' ? '周期' : 'Period';
  const header = `<thead><tr>
    <th>${periodLabel}</th>
    <th class="r">${t(vm, 'repRevenue')}</th>
    <th class="r">${t(vm, 'repCost')}</th>
    <th class="r">${t(vm, 'repProfit')}</th>
    <th class="r">${t(vm, 'repBottlesOut')}</th>
    <th class="r">${t(vm, 'repBottlesIn')}</th>
  </tr></thead>`;
  const body = rows
    .map(row => {
      const profitCls = row.profitFen >= 0 ? 'up' : 'down';
      return `<tr>
        <td><b>${esc(row.period)}</b></td>
        <td class="r">${money(row.revenueFen)}</td>
        <td class="r dim">${money(row.costFen)}</td>
        <td class="r ${profitCls}">${signedMoney(row.profitFen)}</td>
        <td class="r dim">${row.bottlesOut}</td>
        <td class="r dim">${row.bottlesIn}</td>
      </tr>`;
    })
    .join('');
  return `<table class="rep-table">${header}<tbody>${body}</tbody></table>`;
}

/** 库存经营指标 */
export function reportMetricsHtml(vm: ViewModel): string {
  const totalBottles = vm.inventory.totalBottles;
  const outLast30 = vm.entries
    .filter(e => e.kind === 'out' && e.occurredAt >= Date.now() - 30 * 86_400_000)
    .reduce((s, e) => s + Math.abs(e.bottlesDelta), 0);
  const perDay = outLast30 / 30;
  const turnoverDays = perDay > 0 ? Math.round(totalBottles / perDay) : 0;

  // 库龄分布
  const now = Date.now();
  const age30 = vm.products.filter(p => {
    const stock = stockOf(vm, p.id);
    return stock.totalBottles > 0 && stock.lastOutboundAt && now - stock.lastOutboundAt < 30 * 86_400_000;
  }).length;
  const age90 = vm.products.filter(p => {
    const stock = stockOf(vm, p.id);
    return stock.totalBottles > 0 && stock.lastOutboundAt && now - stock.lastOutboundAt >= 30 * 86_400_000 && now - stock.lastOutboundAt < 90 * 86_400_000;
  }).length;
  const age180 = vm.products.filter(p => {
    const stock = stockOf(vm, p.id);
    return stock.totalBottles > 0 && stock.lastOutboundAt && now - stock.lastOutboundAt >= 90 * 86_400_000 && now - stock.lastOutboundAt < 180 * 86_400_000;
  }).length;
  const age180plus = vm.products.filter(p => {
    const stock = stockOf(vm, p.id);
    return stock.totalBottles > 0 && (!stock.lastOutboundAt || now - stock.lastOutboundAt >= 180 * 86_400_000);
  }).length;

  // 滞销数量
  const slowCount = vm.products.filter(p => statusOf(vm, p) === 'slow').length;
  // 缺货次数（近30天）
  const outCount = vm.alerts.filter(a => a.kind === 'out' && a.createdAt >= now - 30 * 86_400_000).length;
  // 盘点差异率
  const stocktakeEntries = vm.entries.filter(e => e.kind === 'stocktake' && e.occurredAt >= now - 30 * 86_400_000);
  const varianceEntries = stocktakeEntries.filter(e => e.bottlesDelta !== 0);
  const varianceRate = stocktakeEntries.length > 0 ? Math.round(varianceEntries.length / stocktakeEntries.length * 100) : 0;

  const metrics = [
    { label: vm.lang === 'zh' ? '库存周转天数' : 'Turnover Days', value: turnoverDays > 0 ? `${turnoverDays}` : '—', unit: vm.lang === 'zh' ? '天' : 'd' },
    { label: vm.lang === 'zh' ? '库龄 <30天' : 'Age <30d', value: String(age30), unit: vm.lang === 'zh' ? '款' : 'skus' },
    { label: vm.lang === 'zh' ? '库龄 30-90天' : 'Age 30-90d', value: String(age90), unit: vm.lang === 'zh' ? '款' : 'skus' },
    { label: vm.lang === 'zh' ? '库龄 90-180天' : 'Age 90-180d', value: String(age180), unit: vm.lang === 'zh' ? '款' : 'skus' },
    { label: vm.lang === 'zh' ? '库龄 >180天' : 'Age >180d', value: String(age180plus), unit: vm.lang === 'zh' ? '款' : 'skus' },
    { label: vm.lang === 'zh' ? '滞销数量' : 'Stale Items', value: String(slowCount), unit: vm.lang === 'zh' ? '款' : 'skus' },
    { label: vm.lang === 'zh' ? '近30天缺货' : 'Out of Stock (30d)', value: String(outCount), unit: vm.lang === 'zh' ? '次' : 'times' },
    { label: vm.lang === 'zh' ? '盘点差异率' : 'Variance Rate', value: `${varianceRate}%`, unit: '' }
  ];

  return `<div class="metrics-grid">
    <div class="metrics-title">${vm.lang === 'zh' ? '库存经营指标' : 'Inventory Metrics'}</div>
    <div class="metrics-items">
      ${metrics.map(m => `<div class="metric-item"><label>${m.label}</label><div class="v">${m.value}<small>${m.unit}</small></div></div>`).join('')}
    </div>
  </div>`;
}

export function customerHtml(vm: ViewModel): string {
  const rows = vm.customers.map(cu => {
    const orders = vm.salesOrders.filter(o => o.customerId === cu.id && o.status === 'shipped');
    const revenueFen = orders.reduce((s, o) => s + o.revenueFen, 0);
    const profitFen = orders.reduce((s, o) => s + o.grossProfitFen, 0);
    const name = vm.lang === 'zh' ? cu.nameZh : cu.nameEn ?? cu.nameZh;
    return `<div class="cu-card${cu.archived ? ' archived' : ''}">
      <div class="cu-name">${esc(name)}${cu.archived ? `<span class="st st-archived">${vm.lang === 'zh' ? '已停用' : 'Archived'}</span>` : ''}</div>
      ${cu.phone ? `<div class="cu-sub dim">${esc(cu.phone)}</div>` : ''}
      ${cu.note ? `<div class="cu-sub dim">${esc(cu.note)}</div>` : ''}
      <div class="cu-kpis">
        <div><span class="dim">${t(vm, 'cuRevenue')}</span><b>${money(revenueFen)}</b></div>
        <div><span class="dim">${t(vm, 'cuProfit')}</span><b>${signedMoney(profitFen)}</b></div>
        <div><span class="dim">${t(vm, 'cuOrders')}</span><b>${orders.length}</b></div>
      </div>
      <div class="cu-actions">
        <button class="btn-ghost sm" data-cu-act="edit" data-cu="${cu.id}">${t(vm, 'cuEdit')}</button>
        ${cu.archived
          ? `<button class="btn-ghost sm" data-cu-act="restore" data-cu="${cu.id}">${vm.lang === 'zh' ? '恢复启用' : 'Reactivate'}</button>`
          : `<button class="btn-danger sm" data-cu-act="del" data-cu="${cu.id}">${vm.lang === 'zh' ? '停用/删除' : 'Archive/Delete'}</button>`}
      </div>
    </div>`;
  });
  return rows.length ? rows.join('') : `<div class="empty">${t(vm, 'cuEmpty')}</div>`;
}

export function giftHtml(vm: ViewModel): string {
  const now = Date.now();
  const rows = vm.giftCards.map(g => {
    const product = productById(vm, g.spiritId);
    const name = product ? esc(nameOf(product, vm.lang)) : esc(g.spiritId);
    const expired = g.status !== 'redeemed' && g.expiredAt !== undefined && g.expiredAt <= now;
    const effectiveStatus = g.status === 'redeemed' ? 'redeemed' : expired ? 'expired' : g.status;
    const statusLabel =
      effectiveStatus === 'active' ? t(vm, 'giftActive')
      : effectiveStatus === 'redeemed' ? t(vm, 'giftRedeemed')
      : t(vm, 'giftExpired');
    const expiredText = g.expiredAt ? shortDate(vm, g.expiredAt) : '—';
    const redeemHint = effectiveStatus === 'redeemed'
      ? `<div class="g-sub dim">${vm.lang === 'zh' ? '已兑换，不能重复使用' : 'Redeemed; cannot be reused'}</div>`
      : expired
        ? `<div class="g-sub dim">${vm.lang === 'zh' ? '已过期，不能兑换' : 'Expired; cannot be redeemed'}</div>`
        : '';
    return `<div class="g-card">
      <div class="g-head">
        <span class="g-no">#${esc(g.id)}</span>
        <span class="st st-${effectiveStatus}">${statusLabel}</span>
      </div>
      <div class="g-body">
        <b>${name}</b> <span class="dim">${esc(warehouseName(vm, g.warehouse))}</span>
      </div>
      <div class="g-sub dim">${g.bottles} ${t(vm, 'bottle')} · ${money(g.issuePriceFen)} / ${t(vm, 'bottle')} · ${esc(g.note ?? '')}</div>
      <div class="g-sub dim">${t(vm, 'giftExpire')}: ${esc(expiredText)}</div>
      ${redeemHint}
    </div>`;
  });
  return rows.length ? rows.join('') : `<div class="empty">${vm.lang === 'zh' ? '暂无提货卡' : 'No gift cards'}</div>`;
}

export function ledgerHtml(vm: ViewModel, limit = Number.POSITIVE_INFINITY): string {
  const all = vm.entries
    .slice()
    .sort((a, b) => b.occurredAt - a.occurredAt);
  const list = all
    .slice(0, limit)
    .map(entry => {
      const product = productById(vm, entry.spiritId);
      const name = product ? esc(nameOf(product, vm.lang)) : esc(entry.spiritId);
      const kind = flowKind(vm, entry);
      const cu = entry.customerId ? vm.customers.find(c => c.id === entry.customerId) : undefined;
      const cuName = cu ? (vm.lang === 'zh' ? cu.nameZh : cu.nameEn ?? cu.nameZh) : '';
      const isReverseable = entry.kind !== 'undo' && entry.kind !== 'reversal' && !entry.reversesEntryId;
      const revBtn = isReverseable
        ? `<button class="btn-danger sm ledger-rev" data-entry="${entry.id}">${t(vm, 'flowReversal')}</button>`
        : '';
      const bottlesDelta = entry.bottlesDelta > 0 ? `+${entry.bottlesDelta}` : String(entry.bottlesDelta);
      const moneyStr = entry.unitPriceFen !== undefined && entry.unitPriceFen > 0 ? money(entry.unitPriceFen) : '';
      return `<tr>
        <td>${shortDate(vm, entry.occurredAt)} <span class="dim">${shortTime(vm, entry.occurredAt)}</span></td>
        <td><span class="k ${kind.cls}">${kind.label}</span></td>
        <td>${name}</td>
        <td class="dim">${esc(warehouseName(vm, entry.warehouse))}</td>
        <td class="r">${bottlesDelta}</td>
        <td class="r">${moneyStr}</td>
        <td class="r dim">${entry.grossProfitFen !== undefined ? signedMoney(entry.grossProfitFen) : ''}</td>
        <td class="dim">${cuName ? esc(cuName) : ''}${entry.note ? ` · ${esc(entry.note)}` : ''}</td>
        <td>${revBtn}</td>
      </tr>`;
    })
    .join('');
  return `<table class="ledger-table"><thead><tr>
    <th>时间</th><th>类型</th><th>酒品</th><th>仓位</th><th class="r">瓶数</th><th class="r">单价</th><th class="r">毛利</th><th>备注</th><th></th>
  </tr></thead><tbody>${list}</tbody></table>` +
    (all.length > limit
      ? `<div style="text-align:center;padding:12px"><button class="btn-ghost sm" id="ledgerMoreBtn">${vm.lang === 'zh' ? `加载更多（已显示 ${limit}/${all.length}）` : `Load more (${limit}/${all.length})`}</button></div>`
      : '');
}

// ===== 盘点任务 =====

export function stocktakeHtml(vm: ViewModel): string {
  if (vm.stocktakeTasks.length === 0) return `<div class="empty">${t(vm, 'stEmpty')}</div>`;
  const tasks = vm.stocktakeTasks.slice().sort((a, b) => b.createdAt - a.createdAt);
  const cards = tasks.map(task => {
    const lines = vm.stocktakeLines.filter(l => l.taskId === task.id);
    // 按品类 + 品牌分组
    const groups = new Map<string, typeof lines>();
    for (const line of lines) {
      const product = productById(vm, line.spiritId);
      if (!product) continue;
      const key = `${product.category}|${product.brandZh ?? product.brandEn ?? ''}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(line);
    }
    const totals = lines.reduce((acc, l) => {
      acc.book += l.bookBottles;
      acc.physical += l.physicalBottles;
      acc.diff += l.diff;
      if (l.diff > 0) acc.gain += l.diff;
      if (l.diff < 0) acc.loss += -l.diff;
      return acc;
    }, { book: 0, physical: 0, diff: 0, gain: 0, loss: 0 });

    const linesHtml = [...groups.entries()].map(([key, groupLines]) => {
      const [catKey, brand] = key.split('|');
      const catName = translateCat(vm, catKey ?? '');
      const gTotals = groupLines.reduce((acc, l) => {
        acc.book += l.bookBottles; acc.physical += l.physicalBottles; acc.diff += l.diff; return acc;
      }, { book: 0, physical: 0, diff: 0 });
      const editable = task.status === 'draft';
      const rows = groupLines.map(line => {
        const product = productById(vm, line.spiritId)!;
        const name = nameOf(product, vm.lang);
        const diffCls = line.diff === 0 ? 'diff-zero' : line.diff > 0 ? 'diff-gain' : 'diff-loss';
        const diffText = line.diff === 0 ? '—' : (line.diff > 0 ? `+${line.diff} ${t(vm, 'stProfit')}` : `${line.diff} ${t(vm, 'stLoss')}`);
        const editable = task.status === 'draft';
        const physicalCell = editable
          ? `<input type="number" min="0" class="st-physical" data-line="${line.id}" value="${line.physicalBottles}">`
          : String(line.physicalBottles);
        return `<tr class="${diffCls}">
          <td class="st-name">${esc(name)}</td>
          <td class="r">${line.bookBottles}</td>
          <td class="r">${physicalCell}</td>
          <td class="r st-diff">${diffText}</td>
          ${editable ? `<td><input type="text" class="st-note" data-line="${line.id}" value="${esc(line.note ?? '')}" placeholder="${esc(t(vm, 'stNote'))}"></td>` : ''}
        </tr>`;
      }).join('');
      return `
        <div class="st-group">
          <div class="st-group-head">
            <b>${esc(catName)}</b>
            ${brand ? `<span class="dim">· ${esc(brand)}</span>` : ''}
            <span class="st-subtotal dim">${t(vm, 'stBook')} ${gTotals.book} / ${t(vm, 'stPhysical')} ${gTotals.physical} / ${t(vm, 'stDiff')} ${gTotals.diff}</span>
          </div>
          <table class="st-lines"><thead><tr>
            <th>${esc(t(vm, 'stProduct'))}</th>
            <th class="r">${t(vm, 'stBook')}</th>
            <th class="r">${t(vm, 'stPhysical')}</th>
            <th class="r">${t(vm, 'stDiff')}</th>
            ${editable ? `<th>${esc(t(vm, 'stNote'))}</th>` : ''}
          </tr></thead><tbody>${rows}</tbody></table>
        </div>`;
    }).join('');

    const statusBadge = task.status === 'draft'
      ? `<span class="st-st st-st-draft">${t(vm, 'stDraft')}</span>`
      : `<span class="st-st st-st-sub">${t(vm, 'stSubmitted')}</span>`;
    const submitBtn = task.status === 'draft'
      ? `<button class="btn-primary sm" data-st-submit="${task.id}">${t(vm, 'stSubmit')}</button>`
      : '';
    const warehouseLabel = t(vm, task.warehouse === 'store' ? 'whStore' : task.warehouse === 'warehouse' ? 'whWarehouse' : 'whConsign');

    return `
      <div class="st-task-card" data-task="${task.id}">
        <div class="st-task-head">
          <div>
            <b>#${task.id}</b> ${statusBadge}
            <span class="dim">${warehouseLabel}</span>
            ${task.filterCategory ? `<span class="dim">· ${translateCat(vm, task.filterCategory)}</span>` : ''}
            <span class="dim">· ${shortDate(vm, task.createdAt)}</span>
          </div>
          <div>${submitBtn}</div>
        </div>
        ${linesHtml}
        <div class="st-totals">
          <span class="dim">${t(vm, 'stTotals')}</span>
          <span>${t(vm, 'stBook')} ${totals.book}</span>
          <span>${t(vm, 'stPhysical')} ${totals.physical}</span>
          <span>${t(vm, 'stDiff')} ${totals.diff}</span>
          ${totals.gain > 0 ? `<span class="diff-gain">+${totals.gain} ${t(vm, 'stProfit')}</span>` : ''}
          ${totals.loss > 0 ? `<span class="diff-loss">-${totals.loss} ${t(vm, 'stLoss')}</span>` : ''}
        </div>
      </div>
    `;
  }).join('');
  return cards;
}

function translateCat(vm: ViewModel, cat: string): string {
  const map: Record<string, { zh: string; en: string }> = {
    baijiu: { zh: '白酒', en: 'Baijiu' },
    wine: { zh: '葡萄酒', en: 'Wine' },
    whisky: { zh: '威士忌', en: 'Whisky' },
    beer: { zh: '啤酒', en: 'Beer' }
  };
  return map[cat]?.[vm.lang] ?? cat;
}

// ===== 预警列表扩展：status badge + handle/ignore 按钮 =====

export function alertListRowHtml(vm: ViewModel, alert: InventoryAlert): string {
  const product = productById(vm, alert.spiritId);
  const name = product ? nameOf(product, vm.lang) : alert.spiritId;
  const handle = vm.alertHandles[alert.key]?.slice(-1)[0];
  const statusCls = alert.status === 'handled' ? 'st-handled' : alert.status === 'ignored' ? 'st-ignored' : 'st-open';
  const statusLabel = alert.status === 'handled'
    ? t(vm, 'ruleHandled')
    : alert.status === 'ignored'
    ? t(vm, 'ruleIgnored')
    : t(vm, 'ruleOpen');
  const hasStock = stockOf(vm, alert.spiritId).totalBottles > 0;
  const actions = alert.status === 'open'
    ? `<button class="btn-ghost sm" data-alert-act="transfer" data-alert="${alert.key}">${t(vm, 'alertTransfer')}</button>
       <button class="btn-ghost sm" data-alert-act="restock" data-alert="${alert.key}">${t(vm, 'alertRestock')}</button>
       ${hasStock ? `<button class="btn-ghost sm" data-alert-act="clearance" data-alert="${alert.key}">${t(vm, 'alertClearance')}</button>` : ''}
       <button class="btn-ghost sm" data-alert-act="threshold" data-alert="${alert.key}">${t(vm, 'alertThreshold')}</button>
       <button class="btn-danger sm" data-alert-act="ignore" data-alert="${alert.key}">${t(vm, 'ruleIgnore')}</button>`
    : '';
  const handleNote = handle ? `<div class="dim" style="margin-top:4px;font-size:11px">${esc(handle.handledBy)} · ${shortDate(vm, handle.handledAt)}: ${esc(handle.note ?? handle.action)}</div>` : '';
  return `
    <div class="alert-row" data-alert="${alert.key}">
      <div class="alert-row-head">
        <span class="level level-${alert.level.toLowerCase()}">${alert.level}</span>
        <b>${esc(name)}</b>
        <span class="st-alert ${statusCls}">${statusLabel}</span>
        <span class="dim">${shortDate(vm, alert.createdAt)}</span>
      </div>
      <div class="alert-row-body">${esc(alertReason(vm, alert))}</div>
      ${handleNote}
      <div class="alert-row-actions">${actions}</div>
    </div>
  `;
}

// ===== 预警规则配置：总部默认 + 门店覆盖 =====

export function alertRulesHtml(vm: ViewModel): string {
  // 把 alertConfigs 聚合成 ruleKey → 覆盖值
  const globalOverrides = new Map<string, typeof vm.alertConfigs extends readonly (infer T)[] ? T : never>();
  const storeOverrides = new Map<string, typeof vm.alertConfigs extends readonly (infer T)[] ? T : never>();
  for (const cfg of vm.alertConfigs) {
    if (cfg.storeId === 'global') globalOverrides.set(cfg.ruleKey, cfg);
    else storeOverrides.set(cfg.ruleKey, cfg);
  }
  const ruleKeyLabel = (key: string) => {
    const k = `ruleKey${key.charAt(0).toUpperCase()}${key.slice(1)}`;
    return t(vm, k) === k ? key : t(vm, k);
  };
  const levelOpts = (sel?: string) => {
    const opt = (v: string) => `<option value="${v}" ${sel === v ? 'selected' : ''}>${v}</option>`;
    return opt('P0') + opt('P1') + opt('P2');
  };

  const rows = DEFAULT_ALERT_RULES.map(rule => {
    const g = globalOverrides.get(rule.key);
    const s = storeOverrides.get(rule.key);
    const overrides = g ?? s;
    const effectiveEnabled = overrides?.enabled ?? rule.enabled;
    const effectiveThreshold = overrides?.thresholdValue ?? rule.thresholdValue;
    const effectiveLevel = overrides?.defaultLevel ?? rule.defaultLevel;
    const hasOverride = !!overrides;

    const desc = vm.lang === 'zh' ? rule.descriptionZh : rule.descriptionEn;
    const fieldLabel = rule.thresholdField === 'bottles'
      ? t(vm, 'ruleFieldBottles')
      : rule.thresholdField === 'ratio'
      ? t(vm, 'ruleFieldRatio')
      : t(vm, 'ruleFieldDays');

    return `<div class="rule-row ${hasOverride ? 'has-override' : ''}" data-rule="${rule.key}">
      <div class="rule-head">
        <b>${esc(ruleKeyLabel(rule.key))}</b>
        ${hasOverride ? `<span class="tag tag-p1">${t(vm, 'ruleOverridden')}</span>` : ''}
        <span class="dim">${esc(desc)}</span>
      </div>
      <div class="rule-body">
        <label class="rule-field">
          <span>${t(vm, 'ruleEnabled')}</span>
          <input type="checkbox" ${effectiveEnabled ? 'checked' : ''} data-rule-act="enabled" data-rule="${rule.key}">
        </label>
        <label class="rule-field">
          <span>${fieldLabel}</span>
          <input type="number" step="${rule.thresholdField === 'ratio' ? '0.01' : '1'}" value="${effectiveThreshold}"
                 data-rule-act="threshold" data-rule="${rule.key}" data-rule-field="${rule.thresholdField}">
        </label>
        <label class="rule-field">
          <span>${t(vm, 'ruleLevel')}</span>
          <select data-rule-act="level" data-rule="${rule.key}">${levelOpts(effectiveLevel)}</select>
        </label>
      </div>
    </div>`;
  }).join('');

  return `<div class="rules-panel">
    <div class="rules-head">
      <b>${t(vm, 'ruleTitle')}</b>
      <span class="dim">${t(vm, 'ruleSub')}</span>
    </div>
    ${rows}
  </div>`;
}

/** 侧边面板：商品变动流水列表 + 汇总 */
export function spiritHistoryHtml(
  vm: ViewModel,
  product: Product,
  entries: LedgerEntry[]
): string {
  const head = entries.reduce(
    (s, e) => {
      if (e.bottlesDelta > 0) { s.inBottles += e.bottlesDelta; s.inCost += e.costDeltaFen; }
      else { s.outBottles += -e.bottlesDelta; s.outCost += -e.costDeltaFen; }
      return s;
    },
    { inBottles: 0, outBottles: 0, inCost: 0, outCost: 0 }
  );
  const netBottles = head.inBottles - head.outBottles;
  const productName = nameOf(product, vm.lang);
  if (entries.length === 0) {
    return `<div class="empty"><b>${t(vm, 'spNoEntries')}</b></div>
      <div class="sph-sum">
        <span>${t(vm, 'spSumIn')} <b>+${head.inBottles}</b> <span class="dim">${money(head.inCost)}</span></span>
        <span>${t(vm, 'spSumOut')} <b>-${head.outBottles}</b> <span class="dim">${money(head.outCost)}</span></span>
        <span>${t(vm, 'spSumNet')} <b>${netBottles >= 0 ? '+' : ''}${netBottles}</b></span>
      </div>`;
  }
  const rows = entries.map(e => {
    const k = flowKind(vm, e);
    const cu = e.customerId ? vm.customers.find(c => c.id === e.customerId) : undefined;
    const cuName = cu ? (vm.lang === 'zh' ? cu.nameZh : cu.nameEn ?? cu.nameZh) : '';
    const del = e.bottlesDelta > 0 ? `+${e.bottlesDelta}` : String(e.bottlesDelta);
    const cls = e.bottlesDelta > 0 ? 'pos' : 'neg';
    const unit = e.unitPriceFen !== undefined && e.unitPriceFen > 0 ? money(e.unitPriceFen) : '';
    const cogs = e.cogsFen !== undefined && e.cogsFen !== 0 ? money(e.cogsFen) : '';
    const gross = e.grossProfitFen !== undefined ? signedMoney(e.grossProfitFen) : '';
    const cuTag = cuName ? ` · <span class="dim">${esc(cuName)}</span>` : '';
    const note = e.note ? ` · <span class="dim">${esc(e.note)}</span>` : '';
    return `<tr>
      <td class="dim">${shortDate(vm, e.occurredAt)} ${shortTime(vm, e.occurredAt)}</td>
      <td><span class="k ${k.cls}">${k.label}</span></td>
      <td class="dim">${esc(warehouseName(vm, e.warehouse))}</td>
      <td class="r ${cls}">${del}</td>
      <td class="r dim">${money(e.costDeltaFen)}</td>
      <td class="r">${unit}</td>
      <td class="r dim">${cogs}</td>
      <td class="r">${gross}</td>
      <td>${cuTag}${note}</td>
    </tr>`;
  }).join('');
  return `<table class="ledger-table sph-table">
    <thead><tr>
      <th>时间</th><th>类型</th><th>仓库</th><th class="r">瓶数</th><th class="r">成本变动</th><th class="r">单价</th><th class="r dim">成本价</th><th class="r">毛利</th><th>备注</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <div class="sph-sum noprint">
    <span>${t(vm, 'spSumIn')} <b>+${head.inBottles}</b> <span class="dim">${money(head.inCost)}</span></span>
    <span>${t(vm, 'spSumOut')} <b>-${head.outBottles}</b> <span class="dim">${money(head.outCost)}</span></span>
    <span>${t(vm, 'spSumNet')} <b>${netBottles >= 0 ? '+' : ''}${netBottles}</b></span>
  </div>`;
}
