import type { AlertHandle, AlertKind, AlertLevel, LedgerEntry, Product, SellableWarehouse } from './models';

export type { AlertKind, AlertLevel };

export type AlertStatus = 'open' | 'handled' | 'ignored';

export interface InventoryAlert {
  key: string;
  spiritId: string;
  kind: AlertKind;
  level: AlertLevel;
  valueBottles: number;
  thresholdBottles: number;
  createdAt: number;
  /** 状态：未处理 / 已处理 / 已忽略 */
  status: AlertStatus;
  assignedTo?: string;
  handles: AlertHandle[];
}

/** 规则覆盖表：ruleKey → 覆盖字段 */
export interface ResolvedAlertRule {
  key: string;
  kind: AlertKind;
  thresholdField: 'bottles' | 'ratio' | 'days';
  thresholdValue: number;
  defaultLevel: AlertLevel;
  enabled: boolean;
  descriptionZh: string;
  descriptionEn: string;
}

export interface AlertContext {
  products: readonly Product[];
  inventory: import('./models').Inventory;
  entries: readonly LedgerEntry[];
  demandBottles: Readonly<Record<string, number>>;
  now: number;
  /** 规则覆盖；不传则使用硬编码默认值 */
  rules?: readonly ResolvedAlertRule[];
  /** 门店/仓库标识，用于按 storeId 取 config */
  storeId?: SellableWarehouse | 'global';
  /** 已处理/已忽略的 key 集合；store 里 handles 聚合结果 */
  handledKeys?: Readonly<Record<string, AlertStatus>>;
}

const DAY = 86_400_000;

/**
 * 总部默认预警规则（写死在代码里）。门店通过 StoreAlertConfig 覆盖。
 * evaluateInventoryAlerts 会把 ctx.rules 里的覆盖合并到这里。
 */
export const DEFAULT_ALERT_RULES: readonly ResolvedAlertRule[] = [
  {
    key: 'out',
    kind: 'out',
    thresholdField: 'bottles',
    thresholdValue: 0,
    defaultLevel: 'P0',
    enabled: true,
    descriptionZh: '缺货',
    descriptionEn: 'Out of stock'
  },
  {
    key: 'low',
    kind: 'low',
    thresholdField: 'bottles',
    thresholdValue: 0, // 由 product.safetyStockBottles 动态替换
    defaultLevel: 'P1',
    enabled: true,
    descriptionZh: '库存不足安全线',
    descriptionEn: 'Below safety stock'
  },
  {
    key: 'over',
    kind: 'over',
    thresholdField: 'bottles',
    thresholdValue: 3, // safety * 3 触发
    defaultLevel: 'P2',
    enabled: true,
    descriptionZh: '库存积压（安全线的多倍）',
    descriptionEn: 'Overstocked (× safety)'
  },
  {
    key: 'slow',
    kind: 'slow',
    thresholdField: 'days',
    thresholdValue: 30, // 30 天无进出
    defaultLevel: 'P2',
    enabled: true,
    descriptionZh: '滞销：一段时间无进出',
    descriptionEn: 'Stale: no activity for N days'
  },
  {
    key: 'variance',
    kind: 'variance',
    thresholdField: 'ratio',
    thresholdValue: 0.05, // 5% 差异
    defaultLevel: 'P1',
    enabled: true,
    descriptionZh: '盘点差异过大（比例或绝对件数）',
    descriptionEn: 'Large stocktake variance'
  }
];

/** 解析规则：把 ctx.rules（门店覆盖）合并到 DEFAULT_ALERT_RULES */
function resolveRules(ctxRules?: readonly ResolvedAlertRule[]): ReadonlyArray<ResolvedAlertRule> {
  if (!ctxRules || ctxRules.length === 0) return DEFAULT_ALERT_RULES;
  const map = new Map<string, ResolvedAlertRule>();
  for (const rule of DEFAULT_ALERT_RULES) map.set(rule.key, rule);
  for (const rule of ctxRules) map.set(rule.key, { ...map.get(rule.key)!, ...rule });
  return [...map.values()];
}

/** 创建带默认状态的 alert */
function makeAlert(
  ctx: AlertContext,
  base: Omit<InventoryAlert, 'status' | 'handles'>
): InventoryAlert {
  const status = (ctx.handledKeys?.[base.key] ?? 'open') as AlertStatus;
  const handled = status === 'open' ? [] : (/* 实际 handles 在 store 里 */ []);
  return { ...base, status, handles: handled };
}

function latestStocktake(entries: readonly LedgerEntry[], spiritId: string): LedgerEntry | undefined {
  let latest: LedgerEntry | undefined;
  const reversed = reversedEntryIds(entries);
  for (const entry of entries) {
    if (entry.spiritId !== spiritId || entry.kind !== 'stocktake') continue;
    if (reversed.has(entry.id)) continue;
    if (!latest || entry.occurredAt > latest.occurredAt) latest = entry;
  }
  return latest;
}

/** 被红冲/撤销过的原流水 ID 集合 */
function reversedEntryIds(entries: readonly LedgerEntry[]): Set<string> {
  const ids = new Set<string>();
  for (const entry of entries) {
    if (entry.reversesEntryId) ids.add(entry.reversesEntryId);
  }
  return ids;
}

/** 纯函数：相同上下文必得相同结果 */
export function evaluateInventoryAlerts(ctx: AlertContext): InventoryAlert[] {
  const alerts: InventoryAlert[] = [];
  const rules = resolveRules(ctx.rules);
  const isEnabled = (key: string) => rules.find(r => r.key === key)?.enabled ?? true;

  for (const product of ctx.products) {
    const stock = ctx.inventory.spirits[product.id];
    const onHand = stock?.totalBottles ?? 0;
    const safety = product.safetyStockBottles;
    const demand = ctx.demandBottles[product.id] ?? 0;
    const lastOut = stock?.lastOutboundAt;
    const slowRule = rules.find(r => r.key === 'slow');
    const slowDays = slowRule?.thresholdValue ?? 30;
    // 滞销只看“最近一次出库”，入库不算动销；超储只看库存量，与最近动作无关
    const noOutbound = lastOut === undefined || ctx.now - lastOut > slowDays * DAY;

    // out / low 共用一段逻辑
    if (onHand === 0) {
      if (demand > 0 && isEnabled('out')) {
        alerts.push(makeAlert(ctx, {
          key: `${product.id}:out`,
          spiritId: product.id,
          kind: 'out',
          level: rules.find(r => r.key === 'out')?.defaultLevel ?? 'P0',
          valueBottles: 0,
          thresholdBottles: demand,
          createdAt: ctx.now
        }));
      } else if (isEnabled('low')) {
        alerts.push(makeAlert(ctx, {
          key: `${product.id}:low`,
          spiritId: product.id,
          kind: 'low',
          level: rules.find(r => r.key === 'low')?.defaultLevel ?? 'P1',
          valueBottles: 0,
          thresholdBottles: safety,
          createdAt: ctx.now
        }));
      }
      continue;
    }

    if (onHand <= safety && isEnabled('low')) {
      alerts.push(makeAlert(ctx, {
        key: `${product.id}:low`,
        spiritId: product.id,
        kind: 'low',
        level: rules.find(r => r.key === 'low')?.defaultLevel ?? 'P1',
        valueBottles: onHand,
        thresholdBottles: safety,
        createdAt: ctx.now
      }));
    } else {
      const overRule = rules.find(r => r.key === 'over');
      if (overRule?.enabled && onHand >= safety * overRule.thresholdValue) {
        alerts.push(makeAlert(ctx, {
          key: `${product.id}:over`,
          spiritId: product.id,
          kind: 'over',
          level: overRule.defaultLevel,
          valueBottles: onHand,
          thresholdBottles: safety * overRule.thresholdValue,
          createdAt: ctx.now
        }));
      } else if (slowRule?.enabled && noOutbound) {
        alerts.push(makeAlert(ctx, {
          key: `${product.id}:slow`,
          spiritId: product.id,
          kind: 'slow',
          level: slowRule.defaultLevel,
          valueBottles: onHand,
          thresholdBottles: 0,
          createdAt: ctx.now
        }));
      }
    }

    if (isEnabled('variance')) {
      const rule = rules.find(r => r.key === 'variance')!;
      const stocktake = latestStocktake(ctx.entries, product.id);
      if (stocktake && stocktake.bottlesDelta !== 0) {
        const delta = Math.abs(stocktake.bottlesDelta);
        const before = onHand - stocktake.bottlesDelta;
        const ratio = before > 0 ? delta / before : 1;
        const overCase = delta >= product.bottlesPerCase * 3;
        if (ratio >= rule.thresholdValue || overCase) {
          alerts.push(makeAlert(ctx, {
            key: `${product.id}:variance`,
            spiritId: product.id,
            kind: 'variance',
            level: rule.defaultLevel,
            valueBottles: delta,
            thresholdBottles: product.bottlesPerCase * 3,
            createdAt: stocktake.occurredAt
          }));
        }
      }
    }
  }

  return alerts;
}

export const ALERT_LEVEL_ORDER: Record<AlertLevel, number> = { P0: 0, P1: 1, P2: 2 };

/** 缺货建议：调拨量不得超过来源仓可用量，未满足的部分单列为采购缺口 */
export interface TransferAdvice {
  /** 本期需要补足的瓶数 */
  needBottles: number;
  /** 可从来源仓调拨的瓶数（≤ 来源仓可用量） */
  transferBottles: number;
  /** 来源仓不够、需要采购补货的瓶数 */
  gapBottles: number;
}

export function transferAdvice(needBottles: number, sourceBottles: number): TransferAdvice {
  const need = Math.max(0, Math.ceil(needBottles));
  const source = Math.max(0, Math.floor(sourceBottles));
  const transferBottles = Math.min(need, source);
  return { needBottles: need, transferBottles, gapBottles: need - transferBottles };
}

export function sortAlerts(alerts: readonly InventoryAlert[]): InventoryAlert[] {
  return [...alerts].sort(
    (a, b) =>
      ALERT_LEVEL_ORDER[a.level as AlertLevel] - ALERT_LEVEL_ORDER[b.level as AlertLevel] ||
      a.key.localeCompare(b.key)
  );
}
