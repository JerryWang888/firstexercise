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
