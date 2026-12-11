/** 所有金额以整数分存储，避免浮点累计误差。 */
export function roundHalfUp(value: number): number {
  return Math.floor(value + 0.5);
}

export function yuanToFen(input: string | number): number | null {
  const raw = typeof input === 'number' ? String(input) : input.trim().replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return null;
  const [integer, fraction = ''] = raw.split('.');
  const fen = Number(integer) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(fen) ? fen : null;
}

export function formatYuan(fen: number): string {
  const negative = fen < 0;
  const abs = Math.abs(fen);
  const yuan = Math.floor(abs / 100);
  const cents = String(abs % 100).padStart(2, '0');
  return `${negative ? '-' : ''}¥${yuan.toLocaleString('en-US')}.${cents}`;
}

export function formatSignedYuan(fen: number): string {
  return `${fen > 0 ? '+' : ''}${formatYuan(fen)}`;
}
