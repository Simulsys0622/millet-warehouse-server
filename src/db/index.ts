import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import bcrypt from 'bcryptjs'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { env } from '../env.js'
import { inventoryItems } from './schema.js'
import { seedInventory } from './seed-inventory.js'

fs.mkdirSync(path.dirname(env.databasePath), { recursive: true })

/** better-sqlite3 连接（同步 API，单进程写入天然串行） */
export const sqlite = new Database(env.databasePath)

// WAL 模式 + 忙等待，降低多人偶发同时写入时的锁冲突
sqlite.pragma('journal_mode = WAL')
sqlite.pragma('foreign_keys = ON')
sqlite.pragma('busy_timeout = 5000')

export const db = drizzle(sqlite)

const CREATE_USERS_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'R_USER',
  created_at TEXT NOT NULL
);
`

const createInventoryTableSql = (tableName: string) => `
CREATE TABLE IF NOT EXISTS ${tableName} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sku TEXT NOT NULL COLLATE NOCASE UNIQUE,
  name TEXT NOT NULL,
  ip TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL,
  spec TEXT NOT NULL,
  price REAL NOT NULL DEFAULT 0,
  stock INTEGER NOT NULL DEFAULT 0,
  safety_stock INTEGER NOT NULL DEFAULT 0,
  location TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'on_sale',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`

/**
 * 早期版本 inventory_items.id 是 TEXT（UUID）；这里自动迁移成 INTEGER PRIMARY KEY AUTOINCREMENT。
 * 迁移保留全部业务字段，重新生成 1..N 的数字主键，并按原 rowid 顺序写入。
 */
function migrateInventoryIdToInteger() {
  const columns = sqlite.prepare('PRAGMA table_info(inventory_items)').all() as Array<{
    name: string
    type: string
  }>
  if (columns.length === 0) return
  const idColumn = columns.find((column) => column.name === 'id')
  if (!idColumn || idColumn.type.toUpperCase() === 'INTEGER') return

  sqlite.transaction(() => {
    sqlite.exec('ALTER TABLE inventory_items RENAME TO inventory_items_old_textid')
    sqlite.exec(createInventoryTableSql('inventory_items'))
    sqlite.exec(`
      INSERT INTO inventory_items
        (sku, name, ip, role, category, spec, price, stock, safety_stock, location, status, note, created_at, updated_at)
      SELECT
        sku, name, ip, role, category, spec, price, stock, safety_stock, location, status, note, created_at, updated_at
      FROM inventory_items_old_textid
      ORDER BY rowid
    `)
    sqlite.exec('DROP TABLE inventory_items_old_textid')
  })()
}

function seedUsers() {
  const { count } = sqlite.prepare('SELECT COUNT(*) AS count FROM users').get() as {
    count: number
  }
  if (count > 0) return

  // 演示账号，密码统一为 123456（上线前请修改）
  const defaultUsers = [
    { username: 'Super', displayName: '星野店长', email: 'owner@millet.local', role: 'R_SUPER' },
    { username: 'Admin', displayName: '仓库管理员', email: 'admin@millet.local', role: 'R_ADMIN' },
    { username: 'User', displayName: '小葵', email: 'user@millet.local', role: 'R_USER' }
  ]
  const passwordHash = bcrypt.hashSync('123456', 10)
  const insert = sqlite.prepare(
    'INSERT INTO users (username, password_hash, display_name, email, role, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  )
  const now = new Date().toISOString()
  const run = sqlite.transaction(() => {
    for (const item of defaultUsers) {
      insert.run(item.username, passwordHash, item.displayName, item.email, item.role, now)
    }
  })
  run()
}

/** 种子数据中的 id 是旧版 TEXT 示例 ID，插入时去掉它，让数据库自增数字主键 */
function seedInventoryRows() {
  return seedInventory.map((item) => {
    const { id: _legacyId, ...row } = item
    return row
  })
}

function insertSeedInventory() {
  db.insert(inventoryItems).values(seedInventoryRows()).run()
}

/** 建表 + 首次启动时写入演示账号和 23 条示例库存 */
export function initDatabase() {
  sqlite.exec(CREATE_USERS_SQL)
  // 已有的旧 TEXT 主键表先迁移，否则新建数字主键表
  const hasInventoryTable = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'inventory_items'")
    .get()
  if (hasInventoryTable) migrateInventoryIdToInteger()
  else sqlite.exec(createInventoryTableSql('inventory_items'))
  seedUsers()
  const { count } = sqlite.prepare('SELECT COUNT(*) AS count FROM inventory_items').get() as {
    count: number
  }
  if (count === 0) insertSeedInventory()
}

/** 恢复为初始的 23 条示例库存（保留用户账号） */
export function resetInventoryToSeed() {
  db.transaction((tx) => {
    tx.delete(inventoryItems).run()
    // 重置示例数据时让自增主键重新从 1 开始，保持每次重置后的结果一致
    sqlite.exec("DELETE FROM sqlite_sequence WHERE name = 'inventory_items'")
    tx.insert(inventoryItems).values(seedInventoryRows()).run()
  })
  return db.select().from(inventoryItems).orderBy(sql`rowid`).all()
}

export function closeDatabase() {
  sqlite.close()
}
