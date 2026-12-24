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

const CREATE_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'R_USER',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS inventory_items (
  id TEXT PRIMARY KEY,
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

function insertSeedInventory() {
  db.insert(inventoryItems).values(seedInventory).run()
}

/** 建表 + 首次启动时写入演示账号和 23 条示例库存 */
export function initDatabase() {
  sqlite.exec(CREATE_TABLES_SQL)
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
    tx.insert(inventoryItems).values(seedInventory).run()
  })
  return db.select().from(inventoryItems).orderBy(sql`rowid`).all()
}

export function closeDatabase() {
  sqlite.close()
}
