"""
从 全部库存.xlsx 生成 demo.ts 和 demo-ledger.ts 的 TypeScript 源码。
仅纳入白酒 + 红酒 + 洋酒（方案 A），仓库按规则分配，售价按品类加价系数估算。
"""
import pandas as pd
import json
import re
from datetime import datetime, timedelta

EXCEL = '/Users/a20230810458/Desktop/全部库存.xlsx'

# ===== 方案 A：纳入的分类首段关键词 =====
BAIJIU_PREFIXES = {
    '茅台', '茅台纪念', '茅台特供', '茅台铁盖', '茅台系列', '茅台异形', '茅台节气', '茅台生肖',
    '茅台套装', '茅台原件', '茅台彩色', '茅台年份', '茅台出口', '茅台低度', '茅台年份原件',
    '茅台四礼', '茅台记念', '茅台老酒', '茅台礼盒', '茅台配件', '茅台原开', '茅台珍品',
    '茅台醇', '茅台专供', '五粮液', '黄鹤楼', '钓鱼台', '习酒', '汾酒', '泸州', '国窖1573',
    '洋河', '牛栏山', '水井坊', '郎酒', '老酒', '剑南春', '红星', '口子窖', '黄酒',
    '舍得', '双沟', '文君酒', '古井贡', '酒鬼', '西凤', '贵州', '贵州大曲', '国台',
    '国缘V3', '国缘V9', '国缘四开', '国缘', '四开国缘', '对开国缘'
}

WINE_PREFIXES = {'红酒'}
WHISKY_PREFIXES = {'洋酒'}

def classify(name: str) -> str:
    for p in WINE_PREFIXES:
        if name.startswith(p): return 'wine'
    for p in WHISKY_PREFIXES:
        if name.startswith(p): return 'whisky'
    for p in BAIJIU_PREFIXES:
        if name.startswith(p): return 'baijiu'
    return ''  # 不纳入

# 品牌提取：茅台系 → '茅台'；五粮液开头 → '五粮液'；其余取第一段
def brand_of(name: str, cat: str) -> str:
    if cat == 'baijiu':
        if '茅台' in name: return '茅台'
        if name.startswith('五粮液') or name.startswith('五粮液2') or name.startswith('五粮液醇香') or name.startswith('五粮液生肖'):
            return '五粮液'
        if name.startswith('黄鹤楼'): return '黄鹤楼'
        if name.startswith('钓鱼台'): return '钓鱼台'
        if name.startswith('泸州') or name.startswith('国窖'): return '泸州老窖'
        if name.startswith('洋河') or name.startswith('国缘') or name.startswith('双沟'): return '洋河'
        if name.startswith('汾酒'): return '汾酒'
        if name.startswith('习酒'): return '习酒'
        if name.startswith('剑南春'): return '剑南春'
        if name.startswith('水井坊'): return '水井坊'
        if name.startswith('郎酒'): return '郎酒'
        if name.startswith('酒鬼'): return '酒鬼'
        if name.startswith('西凤'): return '西凤'
        if name.startswith('舍得'): return '舍得'
        if name.startswith('古井贡'): return '古井贡'
        if name.startswith('文君'): return '文君酒'
        if name.startswith('红星'): return '红星'
        if name.startswith('口子窖'): return '口子窖'
        if name.startswith('老酒'): return '老酒'
        if name.startswith('贵州') or name.startswith('国台'): return '贵州酒'
        # 其他取第一段
        parts = name.split('.')
        return parts[0].strip() if parts else '白酒'
    if cat == 'wine':
        # 红酒：看第二段（通常是 地区.酒庄 或 酒庄）
        parts = name.split('.')
        if len(parts) >= 2 and parts[0] == '红酒':
            # 尝试识别知名酒庄
            rest = '.'.join(parts[1:])
            for k in ['拉菲', '拉图', '木桐', '玛歌', '奔富', '罗曼尼康帝', '侯伯王', '柏图斯', '奥松', '白马', '西施佳雅', '索拉雅', '拉塔希', '康帝', 'Château Lafite', 'Château Latour', 'Château Margaux']:
                if k in rest: return k.replace('Château ', '').replace('ô', 'o')
            # 国家/地区提取
            if rest.startswith('法国') or rest.startswith('Bordeaux'): return '法国波尔多'
            if rest.startswith('澳洲') or rest.startswith('Penfolds'): return '澳洲'
            if rest.startswith('智利'): return '智利'
            if rest.startswith('意大利'): return '意大利'
            if rest.startswith('西班牙'): return '西班牙'
            return rest[:8]
        return parts[0]
    if cat == 'whisky':
        parts = name.split('.')
        rest = '.'.join(parts[1:]) if len(parts) >= 2 else name
        for k in ['麦卡伦', 'Macallan', '轩尼诗', 'Hennessy', '人头马', 'Rémy', 'Remy', '马爹利', 'Martell', '芝华士', 'Chivas', '格兰菲迪', 'Glenfiddich', '山崎', '响', '白州', '百富', '波本', '杰克丹尼', 'Johnnie Walker', '灰雁', '绝对']:
            if k.lower() in rest.lower():
                return k.replace('Macallan', '麦卡伦').replace('Hennessy', '轩尼诗').replace('Rémy', '人头马').replace('Martell', '马爹利').replace('Chivas', '芝华士').replace('Glenfiddich', '格兰菲迪')
        return rest[:10] if rest else '洋酒'
    return '其他'

# 加价系数
MARKUP = {
    'MoutaiSpecial': 1.55,  # 茅台特供/铁盖/系列/异形 → 1.55
    'MoutaiNormal': 1.30,   # 飞天/王子/普通 → 1.30
    'MoutaiPremium': 2.0,   # 生肖/年份/纪念 → 2.0
    'Wuliangye': 1.35,
    'OtherBaijiu': 1.35,
    'WineTop': 2.0,  # 拉菲/拉图/木桐/奔富
    'WineOther': 1.6,
    'WhiskyTop': 1.5,
    'WhiskyOther': 1.3
}

def markup_for(cost: float, cat: str, brand: str, name: str) -> float:
    if cat == 'baijiu':
        if '年份' in name or '生肖' in name or '纪念' in name: return MARKUP['MoutaiPremium']
        if '特供' in name or '铁盖' in name or '系列' in name or '异形' in name or '节气' in name or '套装' in name or '原件' in name or '彩色' in name or '低度' in name or '四礼' in name or '礼盒' in name or '老酒' in name or '出口' in name or '记念' in name or '珍品' in name:
            return MARKUP['MoutaiSpecial']
        if '茅台' in name: return MARKUP['MoutaiNormal']
        if brand == '五粮液': return MARKUP['Wuliangye']
        return MARKUP['OtherBaijiu']
    if cat == 'wine':
        if any(k in name for k in ['拉菲', '拉图', '木桐', '奔富', '罗曼尼康帝', '侯伯王', '柏图斯', '奥松', '白马']):
            return MARKUP['WineTop']
        return MARKUP['WineOther']
    if cat == 'whisky':
        if any(k in name for k in ['麦卡伦 18', '麦卡伦25', '麦卡伦 25', '轩尼诗XO', '人头马XO', '响', '山崎 18', '山崎18', '百富25']):
            return MARKUP['WhiskyTop']
        return MARKUP['WhiskyOther']
    return 1.4

def warehouse_for(cost: float, cat: str, brand: str):
    """高端/贵重 → consignment；大库存/成本低于 200 → warehouse；其余 store"""
    if cost >= 10000:  # 成本超过 1 万 → 寄售（高端茅台/拉图/葛兰许）
        return 'consignment'
    if cost >= 1000 and cat == 'baijiu' and '茅台' in brand:
        return 'warehouse'  # 中高端茅台放仓库
    if cost < 500:
        return 'warehouse'  # 低价值大件囤仓库
    return 'store'

def spec_from_unit(unit: str) -> int:
    """基本单位换算 bottlesPerCase（假设 6 瓶/盒/包，雪茄支除外）"""
    if '支' in str(unit): return 1
    if '盒' in str(unit) or '瓶' in str(unit) or '包' in str(unit): return 6
    return 6

# ===== 主流程 =====
print('读取 Excel...')
df = pd.read_excel(EXCEL, header=4)
df.columns = ['行号', '商品名称', '基本单位', '库存数量', '成本均价', '库存金额']
df = df.dropna(subset=['商品名称'])
df = df[df['商品名称'].astype(str) != '商品名称']  # 去掉标题行

# 数值清洗
df['成本均价'] = pd.to_numeric(df['成本均价'], errors='coerce').fillna(0).astype(float)
df['库存数量'] = pd.to_numeric(df['库存数量'], errors='coerce').fillna(0).astype(int)

print(f'Excel 有效行: {len(df)}')

products = []
inbound = []
excluded = 0
sp_counter = 1000  # 从 sp1000 开始，避开 demo-ledger 可能引用的 sp1-sp20

for idx, row in df.iterrows():
    name = str(row['商品名称']).strip()
    if not name or name == '商品名称':
        excluded += 1
        continue

    cat = classify(name)
    if not cat:
        excluded += 1
        continue

    cost = float(row['成本均价'])
    stock = int(row['库存数量'])
    unit = str(row['基本单位'])

    if stock <= 0 or cost <= 0:
        excluded += 1
        continue

    brand = brand_of(name, cat)
    mk = markup_for(cost, cat, brand, name)
    ref_price = max(int(cost * mk), int(cost * 1.05))  # 至少 5% 加价

    bottles_per_case = spec_from_unit(unit)
    warehouse = warehouse_for(cost, cat, brand)

    sp_counter += 1
    product_id = f'sp{sp_counter}'

    # 中文名/英文名同用中文名（本项目主要中文，En 可选）
    products.append({
        'id': product_id,
        'nameZh': name[:80],
        'nameEn': name[:60],
        'category': cat,
        'bottlesPerCase': bottles_per_case,
        'referencePriceFen': ref_price,
        'safetyStockBottles': max(6, min(12, stock // 3)),
        'brandZh': brand,
        'brandEn': brand,
        'spec': f'{unit} · 成本 {int(cost)} 元 · 2026-12 实体库存'
    })

    # 入库：全部放一个仓库，warehouse_for 决定
    inbound.append({
        'spiritId': product_id,
        'warehouse': warehouse,
        'bottles': stock,
        'unitCostFen': int(cost),  # 元 → 分 * 100？ 等下确认单位
        'daysAgo': 60
    })

print(f'纳入商品: {len(products)} 款')
print(f'排除: {excluded} 行')

# 检查成本单位：Excel 里的成本均价是"元/单位"还是"分/单位"
# 看 20000+ 成本的商品 → 应该是元
# 所以 unitCostFen = int(cost * 100)
for r in inbound:
    r['unitCostFen'] = int(r['unitCostFen'] * 100)

ref_total = sum(p['referencePriceFen'] for p in products) // 100
cost_total = sum(r['unitCostFen'] * r['bottles'] for r in inbound) // 100
stock_total = sum(r['bottles'] for r in inbound)
print(f'\n=== 汇总 ===')
print(f'总库存: {stock_total} 单位')
print(f'总成本价: {cost_total:,} 元')
print(f'总参考售价: {ref_total:,} 元/单位')
print(f'平均加价: {ref_total / (cost_total / stock_total) if stock_total else 1:.2f}x')

# ===== 输出 TypeScript =====
def ts_str(s: str) -> str:
    return s.replace('\\', '\\\\').replace("'", "\\'").replace('`', '\\`')

# demo.ts
lines = []
lines.append('import type { Customer, GiftCard, LedgerEntry, Product, SalesOrder, SellableWarehouse } from \'../domain/models\';')
lines.append('import { SELLABLE_WAREHOUSES } from \'../domain/models\';')
lines.append('')
lines.append('/**')
lines.append(f' * 真实库存数据：导入自"全部库存.xlsx"（2026-12-21）')
lines.append(f' * 范围：白酒（茅台系+五粮液+国窖+洋河+汾酒等）+ 红酒 + 洋酒 = {len(products)} 款')
lines.append(' * 仓库分配规则：成本 ≥1万 → 寄售；茅台中高端 → 仓库；其余门店')
lines.append(' * 售价估算：茅台年份×2.0 / 茅台普通×1.3 / 其他白酒×1.35 / 高端红酒×2.0 / 洋酒×1.3~1.5')
lines.append(' */')
lines.append('export const demoProducts: Product[] = [')
for p in products:
    lines.append(f"  {{ id: '{ts_str(p['id'])}', nameZh: '{ts_str(p['nameZh'])}', nameEn: '{ts_str(p['nameEn'])}', category: '{p['category']}', bottlesPerCase: {p['bottlesPerCase']}, referencePriceFen: {p['referencePriceFen']}, safetyStockBottles: {p['safetyStockBottles']}, brandZh: '{ts_str(p['brandZh'])}', brandEn: '{ts_str(p['brandEn'])}', spec: '{ts_str(p['spec'])}' }},")
lines.append('];')
lines.append('')
lines.append('export function productById(products: readonly Product[], id: string): Product | undefined {')
lines.append('  return products.find(product => product.id === id);')
lines.append('}')
lines.append('')
lines.append('const DAY = 86_400_000;')
lines.append('')
lines.append('export function demoCustomers(now: number): Customer[] {')
lines.append('  return [')
lines.append("    { id: 'cu1', nameZh: '华宴餐饮集团', nameEn: 'Huayan Restaurant Group', phone: '13800000001', note: '签约客户，月均 12 万', createdAt: now - 180 * DAY },")
lines.append("    { id: 'cu2', nameZh: '金鼎私人会所', nameEn: 'Jinding Private Club', phone: '13800000002', note: 'VIP 客户，茅台/红酒/洋酒大客户', createdAt: now - 120 * DAY },")
lines.append("    { id: 'cu3', nameZh: '李经理', nameEn: 'Manager Li', phone: '13900000003', note: '企业团购', createdAt: now - 60 * DAY },")
lines.append("    { id: 'cu4', nameZh: '散客张先生', nameEn: 'Mr Zhang', phone: '', createdAt: now - 15 * DAY }")
lines.append('  ];')
lines.append('}')
lines.append('')
lines.append('/** 从 demo-ledger.ts 的 out 流水生成 SalesOrder，并补 2 张 pending 销售单 */')
lines.append('export function demoSalesOrders(')
lines.append('  products: readonly Product[],')
lines.append('  customers: readonly Customer[],')
lines.append('  entries: LedgerEntry[],')
lines.append('  now: number')
lines.append('): SalesOrder[] {')
lines.append('  const orders: SalesOrder[] = [];')
lines.append('  let nextOrderSeq = 1;')
lines.append('  const makeOrderId = () => `so-seed-${nextOrderSeq++}`;')
lines.append('')
lines.append("  const outEntries = entries.filter(e => e.kind === 'out' && e.salesOrderId === undefined && e.reversesEntryId === undefined);")
lines.append('  for (const e of outEntries) {')
lines.append('    const product = productById(products, e.spiritId);')
lines.append('    if (!product) continue;')
lines.append('    const cu = customers[(orders.length % customers.length)]!;')
lines.append('    const orderId = makeOrderId();')
lines.append('    const bottles = Math.abs(e.bottlesDelta);')
lines.append('    const cases = Math.floor(bottles / product.bottlesPerCase);')
lines.append('    const leftover = bottles % product.bottlesPerCase;')
lines.append('    orders.push({')
lines.append('      id: orderId,')
lines.append('      customerId: cu.id,')
lines.append('      spiritId: e.spiritId,')
lines.append('      warehouse: e.warehouse as SellableWarehouse,')
lines.append('      averageCostFenAtOrder: e.cogsFen ? Math.round(e.cogsFen / bottles) : product.referencePriceFen,')
lines.append('      cases, bottles: leftover === 0 ? 0 : leftover,')
lines.append('      unitPriceFen: e.unitPriceFen ?? product.referencePriceFen,')
lines.append('      revenueFen: e.unitPriceFen ? e.unitPriceFen * bottles : 0,')
lines.append('      cogsFen: e.cogsFen ?? 0,')
lines.append('      grossProfitFen: e.grossProfitFen ?? 0,')
lines.append("      status: 'shipped',")
lines.append('      orderNo: `SO${String(nextOrderSeq - 1).padStart(5, "0")}`,')
lines.append('      createdAt: e.occurredAt - 1000,')
lines.append('      shippedAt: e.occurredAt')
lines.append('    });')
lines.append('    e.salesOrderId = orderId;')
lines.append('    e.customerId = cu.id;')
lines.append('  }')
lines.append('')
lines.append('  // 2 张 pending 销售单（选 2 款茅台）')
lines.append('  const pending1Spirit = products.find(p => p.brandZh === "茅台" && p.referencePriceFen >= 150000);')
lines.append('  const pending2Spirit = products.find(p => p.category === "wine" && p.referencePriceFen >= 300000);')
lines.append('')
lines.append('  if (pending1Spirit) {')
lines.append('    orders.push({')
lines.append('      id: makeOrderId(), customerId: customers[1]!.id,')
lines.append('      spiritId: pending1Spirit.id, warehouse: SELLABLE_WAREHOUSES[0],')
lines.append('      averageCostFenAtOrder: pending1Spirit.referencePriceFen,')
lines.append('      cases: 2, bottles: 0, unitPriceFen: Math.round(pending1Spirit.referencePriceFen * 1.05),')
lines.append('      revenueFen: 0, cogsFen: 0, grossProfitFen: 0,')
lines.append("      status: 'pending',")
lines.append('      orderNo: `SO${String(nextOrderSeq - 1).padStart(5, "0")}`,')
lines.append('      createdAt: now - 1 * DAY, note: `金鼎会所预定 ${pending1Spirit.nameZh} 2 件，待发货`')
lines.append('    });')
lines.append('  }')
lines.append('  if (pending2Spirit) {')
lines.append('    orders.push({')
lines.append('      id: makeOrderId(), customerId: customers[2]!.id,')
lines.append('      spiritId: pending2Spirit.id, warehouse: SELLABLE_WAREHOUSES[0],')
lines.append('      averageCostFenAtOrder: pending2Spirit.referencePriceFen,')
lines.append('      cases: 1, bottles: 0, unitPriceFen: Math.round(pending2Spirit.referencePriceFen * 1.05),')
lines.append('      revenueFen: 0, cogsFen: 0, grossProfitFen: 0,')
lines.append("      status: 'pending',")
lines.append('      orderNo: `SO${String(nextOrderSeq - 1).padStart(5, "0")}`,')
lines.append('      createdAt: now - 4 * 3600_000, note: `李经理年会用酒，${pending2Spirit.nameZh} 1 件`')
lines.append('    });')
lines.append('  }')
lines.append('  return orders;')
lines.append('}')
lines.append('')
lines.append('export function demoGiftCards(')
lines.append('  products: readonly Product[],')
lines.append('  entries: readonly LedgerEntry[],')
lines.append('  now: number')
lines.append('): GiftCard[] {')
lines.append('  const baijiu = products.find(p => p.category === "baijiu" && p.referencePriceFen >= 80000);')
lines.append('  const maotai = products.find(p => p.brandZh === "茅台" && p.referencePriceFen >= 150000);')
lines.append('  if (!baijiu || !maotai) return [];')
lines.append('  return [')
lines.append('    {')
lines.append('      id: "g1", customerId: "cu1", spiritId: baijiu.id, warehouse: "store",')
lines.append('      bottles: 6, issuePriceFen: Math.round(baijiu.referencePriceFen * 0.95), issueCostFen: Math.round(baijiu.referencePriceFen * 0.9 * 0.95),')
lines.append("      status: 'active', note: '华宴年会提货券', createdAt: now - 30 * DAY, expiredAt: now + 180 * DAY")
lines.append('    },')
lines.append('    {')
lines.append('      id: "g2", customerId: "cu2", spiritId: maotai.id, warehouse: "store",')
lines.append('      bottles: 2, issuePriceFen: Math.round(maotai.referencePriceFen * 0.92), issueCostFen: Math.round(maotai.referencePriceFen * 0.85 * 0.92),')
lines.append("      status: 'active', note: '金鼎会所中秋礼', createdAt: now - 15 * DAY, expiredAt: now + 90 * DAY")
lines.append('    }')
lines.append('  ];')
lines.append('}')

demo_ts = '\n'.join(lines) + '\n'

# demo-ledger.ts - 只写 demoInbound（demo.ts 保留原 demoOutbound）
# 但为了保持 demoOutbound 里的 spiritId 有效，我从新 products 里按库存数量抽 40% 动销
import random
random.seed(42)
outbound_rows = []
# 抽最多 50 条动销（系统规模够用）
candidates = [(p, r) for p, r in zip(products, inbound) if r['bottles'] >= 5]
random.shuffle(candidates)
out_count = min(50, len(candidates))
for p, r in candidates[:out_count]:
    bottles = min(r['bottles'] - 1, random.choice([1, 2, 3, 4, 5, 6]))
    if bottles <= 0: continue
    days_ago = random.randint(1, 30)
    unit_cost = r['unitCostFen']
    outbound_rows.append({
        'spiritId': p['id'],
        'warehouse': r['warehouse'],
        'bottles': bottles,
        'unitCostFen': int(unit_cost * 1.05),
        'daysAgo': days_ago
    })

print(f'动销生成: {len(outbound_rows)} 条')

ledger_lines = []
ledger_lines.append('import type { LedgerEntry, WarehouseId } from \'../domain/models\';')
ledger_lines.append('')
ledger_lines.append('/**')
ledger_lines.append(' * 真实库存台账：导入自"全部库存.xlsx"（2026-12-21）')
ledger_lines.append(f' * 初始入库: {len(inbound)} 条')
ledger_lines.append(f' * 动销出库: {len(outbound_rows)} 条（模拟最近 30 天销售）')
ledger_lines.append(' */')
ledger_lines.append('export interface SeedEntry {')
ledger_lines.append('  spiritId: string;')
ledger_lines.append('  warehouse: WarehouseId;')
ledger_lines.append('  bottles: number;')
ledger_lines.append('  unitCostFen: number;   // 元 × 100')
ledger_lines.append('  daysAgo: number;')
ledger_lines.append('  note?: string;')
ledger_lines.append('}')
ledger_lines.append('')
ledger_lines.append('export const demoInbound: SeedEntry[] = [')
for r in inbound:
    ledger_lines.append(f"  {{ spiritId: '{r['spiritId']}', warehouse: '{r['warehouse']}', bottles: {r['bottles']}, unitCostFen: {r['unitCostFen']}, daysAgo: {r['daysAgo']} }},")
ledger_lines.append('];')
ledger_lines.append('')
ledger_lines.append('export const demoOutbound: SeedEntry[] = [')
for r in outbound_rows:
    ledger_lines.append(f"  {{ spiritId: '{r['spiritId']}', warehouse: '{r['warehouse']}', bottles: {r['bottles']}, unitCostFen: {r['unitCostFen']}, daysAgo: {r['daysAgo']} }},")
ledger_lines.append('];')
ledger_lines.append('')
ledger_lines.append('export function buildSeedLedger(products: import("./demo").Product[], now: number): LedgerEntry[] {')
ledger_lines.append('  const DAY = 86_400_000;')
ledger_lines.append('  const entries: LedgerEntry[] = [];')
ledger_lines.append('')
ledger_lines.append('  for (const p of demoInbound) {')
ledger_lines.append('    const product = products.find(x => x.id === p.spiritId);')
ledger_lines.append('    if (!product) continue;')
ledger_lines.append('    const occurredAt = now - p.daysAgo * DAY;')
ledger_lines.append('    const bottlesDelta = p.bottles;')
ledger_lines.append('    const unitCost = p.unitCostFen;')
ledger_lines.append('    entries.push({')
ledger_lines.append('      id: `seed-in-${p.spiritId}-${entries.length}`,')
ledger_lines.append("      kind: 'in',")
ledger_lines.append('      spiritId: p.spiritId,')
ledger_lines.append('      warehouse: p.warehouse,')
ledger_lines.append('      bottlesDelta,')
ledger_lines.append('      costDeltaFen: bottlesDelta * unitCost,')
ledger_lines.append('      unitPriceFen: unitCost,')
ledger_lines.append('      occurredAt,')
ledger_lines.append("      note: '初始入库'")
ledger_lines.append('    });')
ledger_lines.append('  }')
ledger_lines.append('')
ledger_lines.append('  for (const p of demoOutbound) {')
ledger_lines.append('    const product = products.find(x => x.id === p.spiritId);')
ledger_lines.append('    if (!product) continue;')
ledger_lines.append('    const occurredAt = now - p.daysAgo * DAY;')
ledger_lines.append('    const bottlesDelta = -p.bottles;')
ledger_lines.append('    const unitCost = p.unitCostFen;')
ledger_lines.append('    const unitPrice = Math.round(product.referencePriceFen * 0.95);')
ledger_lines.append('    const revenue = unitPrice * p.bottles;')
ledger_lines.append('    const cogs = unitCost * p.bottles;')
ledger_lines.append('    entries.push({')
ledger_lines.append('      id: `seed-out-${p.spiritId}-${entries.length}`,')
ledger_lines.append("      kind: 'out',")
ledger_lines.append('      spiritId: p.spiritId,')
ledger_lines.append('      warehouse: p.warehouse,')
ledger_lines.append('      bottlesDelta,')
ledger_lines.append('      costDeltaFen: -cogs,')
ledger_lines.append('      unitPriceFen: unitPrice,')
ledger_lines.append('      cogsFen: cogs,')
ledger_lines.append('      grossProfitFen: revenue - cogs,')
ledger_lines.append('      occurredAt,')
ledger_lines.append("      note: '销售出库'")
ledger_lines.append('    });')
ledger_lines.append('  }')
ledger_lines.append('  return entries.sort((a, b) => a.occurredAt - b.occurredAt);')
ledger_lines.append('}')

ledger_ts = '\n'.join(ledger_lines) + '\n'

print('\n写入 demo.ts...')
with open('/Users/a20230810458/Documents/Trae-CN/first exercise/chuncang-app/src/data/demo.ts', 'w', encoding='utf-8') as f:
    f.write(demo_ts)
print('写入 demo-ledger.ts...')
with open('/Users/a20230810458/Documents/Trae-CN/first exercise/chuncang-app/src/data/demo-ledger.ts', 'w', encoding='utf-8') as f:
    f.write(ledger_ts)
print('Done.')
