import type { LedgerEntry } from './models';

export type ReportGranularity = 'day' | 'month' | 'year';

export interface ReportRow {
  /** 2026-12-04 / 2026-12 / 2026 */
  period: string;
  /** 该周期销售流水（kind in out/gift-out/gift-redeem）的毛收入 */
  revenueFen: number;
  /** 该周期 cogs 累计（销售成本 + 提货卡发放成本） */
  costFen: number;
  /** revenue - cost（即 grossProfitFen 累计） */
  profitFen: number;
  /** 该周期出库/发放的瓶数 */
  bottlesOut: number;
  /** 该周期入库的瓶数 */
  bottlesIn: number;
  /** 该周期销售相关流水条数（不含 undo/reversal 的反向） */
  salesEntries: number;
}

/** 判断一条 LedgerEntry 是否属于"销售相关"（需要计入 revenue） */
function isSalesKind(kind: LedgerEntry['kind']): boolean {
  return kind === 'out' || kind === 'gift-out' || kind === 'gift-redeem';
}

/**
 * 从 entries 按天/月/年聚合报表。
 * - undo / reversal 条目会天然抵消原流水（因为它们是反向值），直接累加即可
 * - revenueFen 从销售条目的 unitPriceFen * |bottlesDelta| 重新计算（兼容 gift-out 没填 cogsFen 的情况）
 * - costFen 从 cogsFen 字段累加
 */
export function projectReport(
  entries: readonly LedgerEntry[],
  granularity: ReportGranularity,
  now: number,
  opts: { from?: number; to?: number; spiritId?: string; warehouse?: string } = {}
): ReportRow[] {
  const rows = new Map<string, ReportRow>();

  const filtered = entries.filter(e => {
    if (opts.from && e.occurredAt < opts.from) return false;
    if (opts.to && e.occurredAt > opts.to) return false;
    if (opts.spiritId && e.spiritId !== opts.spiritId) return false;
    if (opts.warehouse && e.warehouse !== opts.warehouse) return false;
    return true;
  });

  for (const entry of filtered) {
    const periodKey = periodOf(entry.occurredAt, granularity);
    let row = rows.get(periodKey);
    if (!row) {
      row = {
        period: periodKey,
        revenueFen: 0,
        costFen: 0,
        profitFen: 0,
        bottlesOut: 0,
        bottlesIn: 0,
        salesEntries: 0
      };
      rows.set(periodKey, row);
    }

    if (entry.bottlesDelta < 0) row.bottlesOut += -entry.bottlesDelta;
    if (entry.bottlesDelta > 0) row.bottlesIn += entry.bottlesDelta;

    if (isSalesKind(entry.kind)) {
      // revenue：unitPriceFen * |bottlesDelta|（gift-out 可能没 cogsFen，但有 unitPriceFen）
      if (entry.unitPriceFen !== undefined && entry.unitPriceFen > 0 && entry.bottlesDelta !== 0) {
        const rev = entry.unitPriceFen * Math.abs(entry.bottlesDelta);
        // undo / reversal 的 unitPriceFen 是正数（反向流水只翻转 bottlesDelta / costDeltaFen），
        // 但它们本来就应该抵消原流水（因为原流水的 revenue 已经计入过，这里反冲）。
        // 不过为了简单：reversal/undo 的 unitPriceFen 也是正数，会导致 revenue 不抵消。
        // 所以对 undo/reversal 我们用负号抵消原收入：
        const sign = entry.kind === 'undo' || entry.kind === 'reversal' ? -1 : 1;
        row.revenueFen += rev * sign;
      }
      if (entry.cogsFen !== undefined && entry.cogsFen > 0) {
        row.costFen += entry.cogsFen;
      }
      // grossProfitFen 是收入 - 成本；undo/reversal 会把原 grossProfitFen 反向（负数）
      if (entry.grossProfitFen !== undefined) {
        row.profitFen += entry.grossProfitFen;
      }
      if (entry.reversesEntryId === undefined) {
        row.salesEntries += 1;
      }
    }
  }

  // 填充零 profit 条目（纯 revenue 没填 grossProfitFen 的 fallback）
  for (const row of rows.values()) {
    if (row.profitFen === 0 && row.revenueFen !== 0) {
      row.profitFen = row.revenueFen - row.costFen;
    }
  }

  return [...rows.values()].sort((a, b) => a.period.localeCompare(b.period));
}

function periodOf(ts: number, granularity: ReportGranularity): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  if (granularity === 'day') {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  if (granularity === 'month') {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  }
  return String(d.getFullYear());
}

/** 今日 00:00 时间戳（本地时区） */
export function startOfDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 本月 1 号 00:00 */
export function startOfMonth(ts: number): number {
  const d = new Date(ts);
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 本年 1 月 1 号 00:00 */
export function startOfYear(ts: number): number {
  const d = new Date(ts);
  d.setMonth(0, 1);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function endOfDay(ts: number): number {
  return startOfDay(ts) + 24 * 60 * 60 * 1000 - 1;
}

export function endOfMonth(ts: number): number {
  const d = new Date(ts);
  d.setMonth(d.getMonth() + 1, 1);
  d.setHours(0, 0, 0, 0);
  return d.getTime() - 1;
}

export function endOfYear(ts: number): number {
  const d = new Date(ts);
  d.setFullYear(d.getFullYear() + 1, 0, 1);
  d.setHours(0, 0, 0, 0);
  return d.getTime() - 1;
}
