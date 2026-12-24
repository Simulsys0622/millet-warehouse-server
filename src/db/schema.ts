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

/** 二次元周边库存台账 */
export const inventoryItems = sqliteTable('inventory_items', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  sku: text('sku').notNull().unique(),
  name: text('name').notNull(),
  ip: text('ip').notNull(),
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
export type InventoryRow = typeof inventoryItems.$inferSelect
export type NewInventoryRow = typeof inventoryItems.$inferInsert
