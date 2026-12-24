import { integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'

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

/**
 * IP / 作品字典表
 * 例如：鸣潮、明日方舟。后续新增 IP 只需要往这张表加一行数据，不需要改表结构。
 */
export const ips = sqliteTable('ips', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  createdAt: text('created_at').notNull()
})

/** 二次元周边库存台账（通过 ip_id 关联到 ips 表） */
export const inventoryItems = sqliteTable('inventory_items', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  /** 所属 IP / 作品，外键 -> ips.id */
  ipId: integer('ip_id')
    .notNull()
    .references(() => ips.id),
  sku: text('sku').notNull().unique(),
  name: text('name').notNull(),
  role: text('role').notNull().default(''),
  category: text('category').notNull(),
  spec: text('spec').notNull(),
  price: real('price').notNull().default(0),
  stock: integer('stock').notNull().default(0),
  safetyStock: integer('safety_stock').notNull().default(0),
  location: text('location').notNull(),
  status: text('status').notNull().default('on_sale'),
  note: text('note').notNull().default(''),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull()
})

export type UserRow = typeof users.$inferSelect
export type IpRow = typeof ips.$inferSelect
export type InventoryRow = typeof inventoryItems.$inferSelect
export type NewInventoryRow = typeof inventoryItems.$inferInsert
