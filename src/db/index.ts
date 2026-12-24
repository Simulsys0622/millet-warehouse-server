import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import bcrypt from 'bcryptjs'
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

/** 初始 IP 字典：后续要加新 IP，在「新增商品」里输入新 IP 名称即可自动建档，也可以直接往 ips 表加一行 */
const DEFAULT_IPS = ['鸣潮', '明日方舟']
const UNCATEGORIZED_IP = '未分类'

const createUsersTableSql = `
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

const createIpsTableSql = `
CREATE TABLE IF NOT EXISTS ips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at TEXT NOT NULL
);
`

const createInventoryTableSql = (tableName = 'inventory_items') => `
CREATE TABLE IF NOT EXISTS ${tableName} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip_id INTEGER NOT NULL REFERENCES ips(id),
  sku TEXT NOT NULL COLLATE NOCASE UNIQUE,
  name TEXT NOT NULL,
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

type SqliteColumn = { name: string; type: string }

function getTableColumns(tableName: string): SqliteColumn[] {
  return sqlite.prepare(`PRAGMA table_info(${tableName})`).all() as SqliteColumn[]
}

function seedDefaultIps() {
  const insert = sqlite.prepare('INSERT OR IGNORE INTO ips (name, created_at) VALUES (?, ?)')
  const now = new Date().toISOString()
  for (const name of DEFAULT_IPS) insert.run(name, now)
}

/** 按名称找 IP，找不到就新建一行并返回 id */
export function getOrCreateIpId(name: string): number {
  const normalized = name.trim()
  const existing = sqlite.prepare('SELECT id FROM ips WHERE name = ?').get(normalized) as
    | { id: number }
    | undefined
  if (existing) return existing.id
  const result = sqlite
    .prepare('INSERT INTO ips (name, created_at) VALUES (?, ?)')
    .run(normalized, new Date().toISOString())
  return Number(result.lastInsertRowid)
}

function getIpIdByName(name: string): number {
  const row = sqlite.prepare('SELECT id FROM ips WHERE name = ?').get(name) as
    | { id: number }
    | undefined
  if (!row) throw new Error(`未找到 IP：${name}`)
  return row.id
}

/**
 * 迁移旧版 inventory_items：
 * 1) 旧版 id 是 TEXT（seed-xx / UUID），新表统一为 INTEGER PRIMARY KEY AUTOINCREMENT
 * 2) 旧版 ip 是 TEXT，新表用 ip_id 外键关联 ips.id
 * 迁移过程中保留所有业务字段，并把旧的 ip 名称自动写入 ips 字典。
 */
function migrateInventoryTableIfNeeded() {
  const columns = getTableColumns('inventory_items')
  if (columns.length === 0) {
    sqlite.exec(createInventoryTableSql())
    return
  }

  const columnNames = columns.map((column) => column.name)
  const idColumn = columns.find((column) => column.name === 'id')
  const needsMigration =
    !columnNames.includes('ip_id') || (idColumn?.type || '').toUpperCase() !== 'INTEGER'
  if (!needsMigration) return

  sqlite.transaction(() => {
    const oldRows = sqlite
      .prepare('SELECT rowid AS __rowid, * FROM inventory_items ORDER BY rowid')
      .all() as Array<Record<string, unknown>>

    if (!columnNames.includes('ip_id') && columnNames.includes('ip')) {
      const insertIp = sqlite.prepare('INSERT OR IGNORE INTO ips (name, created_at) VALUES (?, ?)')
      const now = new Date().toISOString()
      for (const row of oldRows) {
        const ipName = String(row.ip || '').trim() || UNCATEGORIZED_IP
        insertIp.run(ipName, now)
      }
    }

    sqlite.exec('ALTER TABLE inventory_items RENAME TO inventory_items_legacy')
    sqlite.exec(createInventoryTableSql())
    const insert = sqlite.prepare(`
      INSERT INTO inventory_items
        (ip_id, sku, name, role, category, spec, price, stock, safety_stock, location, status, note, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)

    for (const row of oldRows) {
      let ipId: number
      if (row.ip_id) {
        ipId = Number(row.ip_id)
      } else {
        ipId = getOrCreateIpId(String(row.ip || '').trim() || UNCATEGORIZED_IP)
      }
      insert.run(
        ipId,
        row.sku,
        row.name,
        row.role ?? '',
        row.category,
        row.spec,
        row.price,
        row.stock,
        row.safety_stock,
        row.location,
        row.status,
        row.note ?? '',
        row.created_at,
        row.updated_at
      )
    }
    sqlite.exec('DROP TABLE inventory_items_legacy')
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

/** 种子数据的 ip 是名称，插入 inventory_items 时转换为 ip_id；同时去掉旧版 TEXT id */
function seedInventoryRows() {
  return seedInventory.map((item) => {
    const { id: _legacyId, ip, ...row } = item
    return { ...row, ipId: getIpIdByName(ip) }
  })
}

function insertSeedInventory() {
  db.insert(inventoryItems).values(seedInventoryRows()).run()
}

/** 建表 + 数据迁移 + 首次启动时写入演示账号和 23 条《鸣潮》示例库存 */
export function initDatabase() {
  sqlite.exec(createUsersTableSql)
  sqlite.exec(createIpsTableSql)
  seedDefaultIps()
  migrateInventoryTableIfNeeded()
  seedUsers()

  const { count } = sqlite.prepare('SELECT COUNT(*) AS count FROM inventory_items').get() as {
    count: number
  }
  if (count === 0) insertSeedInventory()
}

/** 恢复为初始的 23 条《鸣潮》示例库存（保留用户账号，IP 字典恢复为默认） */
export function resetInventoryToSeed() {
  db.transaction((tx) => {
    tx.delete(inventoryItems).run()
    sqlite.exec("DELETE FROM sqlite_sequence WHERE name IN ('inventory_items', 'ips')")
    sqlite.exec('DELETE FROM ips')
    seedDefaultIps()
    tx.insert(inventoryItems).values(seedInventoryRows()).run()
  })
}

export function closeDatabase() {
  sqlite.close()
}
