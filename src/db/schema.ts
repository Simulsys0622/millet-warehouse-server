import { integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/** 后台登录账号 */
export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  displayName: text('display_name').notNull(),
  email: text('email').notNull().default(''),
  role: text('role').notNull().default('R_USER'),
  createdAt: text('created_at').notNull()
})

/** IP / 作品字典：鸣潮、明日方舟 ... */
export const ips = sqliteTable('ips', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  createdAt: text('created_at').notNull()
})

/**
 * 品类树：parent_id 自关联
 * 一级：吧唧 / 亚克力立牌 / ...
 * 二级：吧唧 → 入队吧唧 / 特殊吧唧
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
 * 系列 / 主题 / 联动
 * kind: normal 普通系列 / collab 联动 / limited 限定 / event 活动快闪
 */
export const series = sqliteTable('series', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ipId: integer('ip_id')
    .notNull()
    .references(() => ips.id),
  name: text('name').notNull(),
  code: text('code').notNull().unique(),
  kind: text('kind').notNull().default('normal'),
  partnerName: text('partner_name'),
  releaseDate: text('release_date'),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: integer('is_active').notNull().default(1),
  createdAt: text('created_at').notNull()
})

/** 二次元周边库存台账 */
export const inventoryItems = sqliteTable('inventory_items', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ipId: integer('ip_id')
    .notNull()
    .references(() => ips.id),
  categoryId: integer('category_id')
    .notNull()
    .references(() => categories.id),
  seriesId: integer('series_id').references(() => series.id),
  sku: text('sku').notNull().unique(),
  name: text('name').notNull(),
  spec: text('spec').notNull(),
  price: real('price').notNull().default(0),
  stock: integer('stock').notNull().default(0),
  safetyStock: integer('safety_stock').notNull().default(0),
  location: text('location').notNull(),
  status: text('status').notNull().default('on_sale'),
  version: text('version').notNull().default(''),
  note: text('note').notNull().default(''),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull()
})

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

export type UserRow = typeof users.$inferSelect
export type IpRow = typeof ips.$inferSelect
export type CategoryRow = typeof categories.$inferSelect
export type CharacterRow = typeof characters.$inferSelect
export type SeriesRow = typeof series.$inferSelect
export type InventoryRow = typeof inventoryItems.$inferSelect
export type NewInventoryRow = typeof inventoryItems.$inferInsert
