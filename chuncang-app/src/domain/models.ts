export type Category = 'baijiu' | 'wine' | 'whisky' | 'beer';

export interface Product {
  id: string;
  nameZh: string;
  nameEn: string;
  category: Category;
  bottlesPerCase: number;
  referencePriceFen: number;
  safetyStockBottles: number;
  /** 展示用：品牌与规格，不参与记账计算 */
  brandZh?: string;
  brandEn?: string;
  spec?: string;
  /** 商品条形码（EAN/UPC 等），扫码优先匹配 */
  barcode?: string;
  /** 360 日手工录入/演示批价，用于波动率计算 */
  priceSeriesFen?: number[];
}

export const SELLABLE_WAREHOUSES = ['store', 'warehouse', 'consignment'] as const;
export type SellableWarehouse = (typeof SELLABLE_WAREHOUSES)[number];
export type WarehouseId = SellableWarehouse | 'transit';
export const ALL_WAREHOUSES: readonly WarehouseId[] = [...SELLABLE_WAREHOUSES, 'transit'];

export type LedgerKind =
  | 'in'          // 进货入库（receive）
  | 'out'         // 销售出库（issue）
  | 'gift-out'    // 提货卡发放（从主库存扣）
  | 'gift-redeem' // 提货卡兑换（绑定销售单，内部同 out）
  | 'transfer-out'
  | 'transfer-in'
  | 'stocktake'
  | 'loss'
  | 'undo'        // 撤销（60s 内反向）
  | 'reversal';   // 红冲（超时限反向）

export type ReverseMode = 'undo' | 'reversal';

export interface LedgerEntry {
  id: string;
  seq?: number;
  spiritId: string;
  warehouse: WarehouseId;
  kind: LedgerKind;
  /** 正数入库/转入；负数出库/转出/盘亏 */
  bottlesDelta: number;
  costDeltaFen: number;
  occurredAt: number;
  unitPriceFen?: number;
  cogsFen?: number;
  grossProfitFen?: number;
  reversesEntryId?: string;
  transferId?: string;
  /** 关联销售单 ID（反结账时批量反向） */
  salesOrderId?: string;
  /** 关联客户 ID（销售出库/提货卡兑换时可选绑定） */
  customerId?: string;
  /** 关联提货卡 ID（gift-out / gift-redeem 时） */
  giftCardId?: string;
  /** 关联盘点任务 ID（批量盘点提交后生成的 stocktake 流水都带） */
  stocktakeTaskId?: string;
  note?: string;
}

export interface SpiritStock {
  spiritId: string;
  totalBottles: number;
  byWarehouse: Record<SellableWarehouse, number>;
  inTransit: number;
  /** 在途库存占用的成本，独立核算，不计入可售库存均价 */
  inTransitCostFen: number;
  remainingCostFen: number;
  averageCostFen: number;
  lastInboundAt?: number;
  lastOutboundAt?: number;
}

export interface Inventory {
  spirits: Record<string, SpiritStock>;
  totalBottles: number;
  totalCostFen: number;
}

export interface DomainError {
  code: string;
  message: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: DomainError };

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function fail<T>(code: string, message: string): Result<T> {
  return { ok: false, error: { code, message } };
}

export interface Clock {
  now(): number;
}

export interface IdGenerator {
  next(): string;
}

// ===== 新需求扩展：客户档案 / 销售单 / 提货卡 =====

export interface Customer {
  id: string;
  nameZh: string;
  nameEn?: string;
  phone?: string;
  /** 累计已实现毛利（报表用），由 projector 实时计算，不直接存 */
  note?: string;
  createdAt: number;
  /** 有历史订单的客户停用而不是删除，保留订单归属 */
  archived?: boolean;
}

export type SalesOrderStatus = 'pending' | 'shipped' | 'reversed' | 'cancelled';

/**
 * 两步走销售单：
 * - pending：已创建、未落库存、可 ship 或 cancel
 * - shipped：已执行销售出库、扣库存记毛利
 * - reversed：已反结账、关联流水已反向
 * - cancelled：手动取消、未产生任何流水
 */
export interface SalesOrder {
  id: string;
  customerId?: string;
  spiritId: string;
  warehouse: SellableWarehouse;
  /** 下单时的平均成本快照（用于预估毛利，ship 时按实际结转） */
  averageCostFenAtOrder: number;
  cases: number;
  bottles: number;
  /** 成交价（每瓶），ship 时写进 LedgerEntry.unitPriceFen */
  unitPriceFen: number;
  /** ship 后由 ledger 汇总填入；pending 时为 0 */
  revenueFen: number;
  cogsFen: number;
  grossProfitFen: number;
  status: SalesOrderStatus;
  /** 单号（人类可读），展示用 */
  orderNo?: string;
  note?: string;
  createdAt: number;
  shippedAt?: number;
  reversedAt?: number;
}

export type GiftCardStatus = 'active' | 'redeemed' | 'expired';

/**
 * 提货卡：和商品同一条库存。
 * - 发放（issue）：从主仓扣货，kind='gift-out'
 * - 兑换（redeem）：绑定销售单发货，kind='gift-redeem'
 */
export interface GiftCard {
  id: string;
  /** 客户可选绑定 */
  customerId?: string;
  spiritId: string;
  warehouse: SellableWarehouse;
  /** 发放的瓶数 */
  bottles: number;
  /** 发放价（每瓶），记在 unitPriceFen */
  issuePriceFen: number;
  issueCostFen: number;
  status: GiftCardStatus;
  note?: string;
  createdAt: number;
  /** 可选过期时间戳 */
  expiredAt?: number;
  /** 兑换时关联的销售单 ID */
  redeemedOrderId?: string;
  redeemedAt?: number;
}

// ===== 盘点单任务 =====

export type StocktakeTaskStatus = 'draft' | 'submitted' | 'rejected';

/**
 * 盘点单任务：选仓库 → 自动拉库存明细 → 每行填实盘数量 → 批量提交。
 * 生成的每条 stocktake 流水都带 stocktakeTaskId 可追溯。
 */
export interface StocktakeTask {
  id: string;
  warehouse: SellableWarehouse;
  /** 盘点范围；不传表示全部品类/品牌 */
  filterCategory?: Category;
  filterBrand?: string;
  status: StocktakeTaskStatus;
  createdAt: number;
  submittedAt?: number;
  note?: string;
}

export interface StocktakeLine {
  id: string;
  taskId: string;
  spiritId: string;
  /** 盘点时的账面瓶数（创建任务瞬间快照，后续库存变动不影响） */
  bookBottles: number;
  /** 实盘瓶数：draft 阶段由用户填，默认 = bookBottles */
  physicalBottles: number;
  /** 差异 = physical - book；draft 阶段可实时算；提交时批量生成 stocktake 流水 */
  diff: number;
  note?: string;
}

// ===== 预警规则（总部默认 + 门店覆盖） =====

export type AlertKind = 'out' | 'low' | 'over' | 'slow' | 'variance';
export type AlertLevel = 'P0' | 'P1' | 'P2';

/**
 * 一条预警规则：kind + 阈值 + 级别。
 * 默认规则由总部在代码中写入 rules[]；门店可通过 StoreAlertConfig 覆盖 threshold/level/enabled。
 */
export interface AlertRule {
  /** 规则唯一 key：如 low-threshold、over-multiple、slow-days、variance-ratio */
  key: string;
  kind: AlertKind;
  /** 判断用的阈值字段：bottles 或 ratio 或 days，具体由 evaluateInventoryAlerts 消费 */
  thresholdField: 'bottles' | 'ratio' | 'days';
  thresholdValue: number;
  /** 未触发或触发后判定的级别 */
  defaultLevel: AlertLevel;
  /** 是否启用 */
  enabled: boolean;
  /** 规则说明（给门店管理员看） */
  descriptionZh: string;
  descriptionEn: string;
}

/** 门店级覆盖：覆盖某个规则的 thresholdValue / defaultLevel / enabled */
export interface StoreAlertConfig {
  /** 门店/仓库标识；单仓库原型里用 WarehouseId 代替 */
  storeId: SellableWarehouse | 'global';
  ruleKey: string;
  thresholdValue?: number;
  defaultLevel?: AlertLevel;
  enabled?: boolean;
  /** 接收人（逗号分隔姓名/账号） */
  assignees?: string;
  /** 提醒方式，逗号分隔：push / email / sms / in-app */
  channels?: string;
  /** 频率：immediate / daily / hourly */
  frequency?: 'immediate' | 'daily' | 'hourly';
  updatedAt: number;
}

// 注意：InventoryAlert 在 alerts.ts 里定义（保持 alerts 模块独立）
// 但为了 models.ts 做引用，这里放一个扩展版本的"处理记录"接口
export interface AlertHandle {
  alertKey: string;
  /** 处理后状态 */
  action: 'handled' | 'ignored' | 'transfer' | 'restock' | 'clearance' | 'threshold';
  note?: string;
  handledAt: number;
  handledBy: string;
}

export type RestockOrderStatus = 'pending' | 'received' | 'cancelled';

export interface RestockOrder {
  id: string;
  orderNo: string;
  alertKey: string;
  spiritId: string;
  warehouse: SellableWarehouse;
  bottles: number;
  status: RestockOrderStatus;
  note?: string;
  createdAt: number;
  receivedAt?: number;
  cancelledAt?: number;
}

export type ClearanceItemStatus = 'pending' | 'sold' | 'removed';

export interface ClearanceItem {
  id: string;
  alertKey: string;
  spiritId: string;
  /** 加入清单时的可清库存快照 */
  bottles: number;
  /** 建议出库仓位（加入时库存最多的仓位） */
  warehouse: SellableWarehouse;
  status: ClearanceItemStatus;
  note?: string;
  createdAt: number;
  soldAt?: number;
  removedAt?: number;
  /** 生成清货销售单后关联的订单 */
  salesOrderId?: string;
  /** 实际清货出库瓶数（可能少于快照，库存不足时按可用库存出库） */
  soldBottles?: number;
}

// ===== 审批中心 =====

export type UserRole = 'boss' | 'sales' | 'warehouse' | 'finance';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected';

/** 非老板角色提交的敏感操作申请，持久化在本地数据中，由老板在审批中心处理 */
export interface ApprovalRequest {
  id: string;
  kind: 'check' | 'damage' | 'supplier-return';
  spiritId: string;
  warehouse: SellableWarehouse;
  cases: number;
  bottles: number;
  /** 提交时的总瓶数快照（盘点时为实盘瓶数） */
  quantity: number;
  /** 单价（分）：破损/供应商退货按成本价，盘点不适用 */
  priceFen: number;
  note?: string;
  applicantRole: UserRole;
  status: ApprovalStatus;
  createdAt: number;
  decidedAt?: number;
  decidedBy?: UserRole;
  remark?: string;
  /** 申请人是否已查看处理结果（用于结果通知） */
  applicantSeen: boolean;
}
