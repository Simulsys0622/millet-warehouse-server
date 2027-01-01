import { integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/** 后台登录账号 */
export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  displayName: text('display_name').notNull(),
  role: text('role').notNull().default('R_USER'),
  avatarUrl: text('avatar_url').notNull().default(''),
  createdAt: text('created_at').notNull()
})

/** 角色：账号所属角色，权限按角色统一配置 */
export const roles = sqliteTable('roles', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  /** JSON 数组，元素为按钮权限标识 */
  permissions: text('permissions').notNull().default('[]'),
  /** JSON 数组，元素为菜单栏权限标识；NULL 表示旧数据待迁移 */
  menus: text('menus'),
  sortOrder: integer('sort_order').notNull().default(0),
  isBuiltin: integer('is_builtin').notNull().default(0),
  createdAt: text('created_at').notNull()
})

/** IP / 作品字典：鸣潮、明日方舟 ... */
export const ips = sqliteTable('ips', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  createdAt: text('created_at').notNull()
})

/**
 * 品类：parent_id 自关联；当前全部为一级品类：
 * 吧唧 / 亚克力立牌 / 亚克力摆件 / 工卡 / 套组
 */
export const categories = sqliteTable('categories', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  parentId: integer('parent_id'),
  name: text('name').notNull(),
  code: text('code').notNull().unique(),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: integer('is_active').notNull().default(1),
  createdAt: text('created_at').notNull()
})

/** 角色字典（挂在 IP 下） */
export const characters = sqliteTable('characters', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ipId: integer('ip_id')
    .notNull()
    .references(() => ips.id),
  name: text('name').notNull(),
  /** 实装版本：1.0 / 1.1 / ... / 4.0 */
  version: text('version').notNull().default(''),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: integer('is_active').notNull().default(1),
  createdAt: text('created_at').notNull()
})

/**
 * 主题：官方主题、活动或联动（如 琉光彩影、深空映像、玄方万象）
 * 与「系列」（跨主题的款型，如 编队立绘、头像双闪）拆成两个独立维度
 */
export const themes = sqliteTable('themes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ipId: integer('ip_id')
    .notNull()
    .references(() => ips.id),
  name: text('name').notNull(),
  code: text('code').notNull().unique(),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: integer('is_active').notNull().default(1),
  createdAt: text('created_at').notNull()
})

/**
 * 系列 / 款型：跨主题的商品线或画风系列（如 编队立绘、头像双闪、头像摆件）
 */
export const series = sqliteTable('series', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ipId: integer('ip_id')
    .notNull()
    .references(() => ips.id),
  name: text('name').notNull(),
  code: text('code').notNull().unique(),
  partnerName: text('partner_name'),
  releaseDate: text('release_date'),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: integer('is_active').notNull().default(1),
  createdAt: text('created_at').notNull()
})

/** 二次元周边库存台账 */
/** 周边档案（全账号共享）：图片、IP、角色、品类、系列、售价与售卖状态 */
export const inventoryItems = sqliteTable('inventory_items', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ipId: integer('ip_id')
    .notNull()
    .references(() => ips.id),
  categoryId: integer('category_id')
    .notNull()
    .references(() => categories.id),
  seriesId: integer('series_id').references(() => series.id),
  /** 所属主题（选填，如 琉光彩影、深空映像） */
  themeId: integer('theme_id').references(() => themes.id),
  /** 款式（选填，用于区分同系列同角色的不同版本） */
  style: text('style').notNull().default(''),
  /** 自定义商品名称（选填）；为空时按「款型 · 品类 · 角色（款式）」自动生成 */
  customName: text('custom_name').notNull().default(''),
  sku: text('sku').notNull().unique(),
  /** 商品图片链接，列表封面使用；空字符串表示用品类默认图标 */
  imageUrl: text('image_url').notNull().default(''),
  price: real('price').notNull().default(0),
  status: text('status').notNull().default('on_sale'),
  note: text('note').notNull().default(''),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull()
})

/** 每个账号各自的库存数量：同一个周边档案在每个账号下有一份库存 */
export const inventoryStocks = sqliteTable(
  'inventory_stocks',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    inventoryItemId: integer('inventory_item_id')
      .notNull()
      .references(() => inventoryItems.id, { onDelete: 'cascade' }),
    stock: integer('stock').notNull().default(0),
    /** 1 表示该商品已加入当前账号的库存列表（库存为 0 时仍保留，用于售罄统计） */
    inInventory: integer('in_inventory').notNull().default(0),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [primaryKey({ columns: [table.userId, table.inventoryItemId] })]
)

/** 全店共享的可出售库存：所有账号看到和操作的同一份库存 */
export const inventorySaleStocks = sqliteTable('inventory_sale_stocks', {
  inventoryItemId: integer('inventory_item_id')
    .primaryKey()
    .references(() => inventoryItems.id, { onDelete: 'cascade' }),
  stock: integer('stock').notNull().default(0),
  /** 1 表示该商品已加入可出售库存列表（库存为 0 时仍保留，用于售罄统计） */
  inInventory: integer('in_inventory').notNull().default(0),
  updatedAt: text('updated_at').notNull()
})

/** 账号个人收藏库存：每个账号独立，不参与出售 */
export const personalCollectionStocks = sqliteTable(
  'personal_collection_stocks',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    inventoryItemId: integer('inventory_item_id')
      .notNull()
      .references(() => inventoryItems.id, { onDelete: 'cascade' }),
    quantity: integer('quantity').notNull().default(1),
    note: text('note').notNull().default(''),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [primaryKey({ columns: [table.userId, table.inventoryItemId] })]
)

/** 商品 ↔ 角色 多对多；sortOrder 保留「今汐 / 守岸人 / 椿」的展示顺序 */
export const inventoryItemCharacters = sqliteTable(
  'inventory_item_characters',
  {
    inventoryItemId: integer('inventory_item_id')
      .notNull()
      .references(() => inventoryItems.id, { onDelete: 'cascade' }),
    characterId: integer('character_id')
      .notNull()
      .references(() => characters.id),
    isPrimary: integer('is_primary').notNull().default(0),
    sortOrder: integer('sort_order').notNull().default(0)
  },
  (table) => [
    primaryKey({ columns: [table.inventoryItemId, table.characterId] })
  ]
)

/** 售出记录：每次售出按当前账号归属，成交价与商品参考售价分开保存 */
export const sales = sqliteTable('sales', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  inventoryItemId: integer('inventory_item_id')
    .notNull()
    .references(() => inventoryItems.id, { onDelete: 'cascade' }),
  quantity: integer('quantity').notNull().default(1),
  unitPrice: real('unit_price').notNull().default(0),
  /** 售出时的成本单价快照，后续改商品成本价不影响历史利润 */
  unitCost: real('unit_cost').notNull().default(0),
  totalAmount: real('total_amount').notNull().default(0),
  channel: text('channel').notNull().default(''),
  buyer: text('buyer').notNull().default(''),
  note: text('note').notNull().default(''),
  soldAt: text('sold_at').notNull(),
  createdAt: text('created_at').notNull()
})

/** 操作日志：记录库存、销售、资料、账号权限等关键操作 */
export const operationLogs = sqliteTable('operation_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  username: text('username').notNull().default(''),
  displayName: text('display_name').notNull().default(''),
  /** 模块：inventory / merch / sales / master-data / users / roles */
  module: text('module').notNull(),
  /** 动作：create / update / delete / stock_in / remove / sale / cancel_sale / reorder */
  action: text('action').notNull(),
  targetType: text('target_type').notNull().default(''),
  targetId: integer('target_id'),
  targetName: text('target_name').notNull().default(''),
  summary: text('summary').notNull().default(''),
  /** JSON：记录改前改后等扩展信息，空字符串表示无 */
  detail: text('detail').notNull().default(''),
  createdAt: text('created_at').notNull()
})

export type UserRow = typeof users.$inferSelect
export type IpRow = typeof ips.$inferSelect
export type CategoryRow = typeof categories.$inferSelect
export type CharacterRow = typeof characters.$inferSelect
export type SeriesRow = typeof series.$inferSelect
export type ThemeRow = typeof themes.$inferSelect
export type InventoryRow = typeof inventoryItems.$inferSelect
export type NewInventoryRow = typeof inventoryItems.$inferInsert
