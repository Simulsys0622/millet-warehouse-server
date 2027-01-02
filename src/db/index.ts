import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import bcrypt from 'bcryptjs'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { env } from '../env.js'
import { seedInventory } from './seed-inventory.js'
import { seedCharacters } from './seed-characters.js'
import {
  BUTTON_PERMISSIONS,
  BUILTIN_ROLE_DEFAULT_MENUS,
  migrateInventoryButtonPermissions,
  migrateLegacyPermissions,
  normalizeMenus,
  normalizePermissions
} from '../lib/permissions.js'

fs.mkdirSync(path.dirname(env.databasePath), { recursive: true })

/** better-sqlite3 连接（同步 API，单进程写入天然串行） */
export const sqlite = new Database(env.databasePath)

// WAL 模式 + 忙等待，降低多人偶发同时写入时的锁冲突
sqlite.pragma('journal_mode = WAL')
sqlite.pragma('foreign_keys = ON')
sqlite.pragma('busy_timeout = 5000')

export const db = drizzle(sqlite)

/** 初始 IP 字典：后续要加新 IP，在「新增商品」里输入新 IP 名称即可自动建档 */
const DEFAULT_IPS = ['鸣潮', '明日方舟']
const UNCATEGORIZED_IP = '未分类'

/**
 * 品类：
 * - 一级品类为分组（徽章 / 亚克力 / 纸品 / 挂件配饰 / 礼盒套组 / 毛绒包袋 / 其他周边）
 * - 二级品类为商品实际挂接的具体品类（吧唧 / 亚克力立牌 / 色纸 …）
 */
const DEFAULT_CATEGORIES: Array<{
  code: string
  name: string
  parentCode: string | null
  sortOrder: number
}> = [
  { code: 'category-badges', name: '徽章', parentCode: null, sortOrder: 1 },
  { code: 'category-acrylic', name: '亚克力', parentCode: null, sortOrder: 2 },
  { code: 'category-paper', name: '纸品', parentCode: null, sortOrder: 3 },
  { code: 'category-accessories', name: '挂件配饰', parentCode: null, sortOrder: 4 },
  { code: 'category-sets', name: '礼盒套组', parentCode: null, sortOrder: 5 },
  { code: 'category-plush-bags', name: '毛绒包袋', parentCode: null, sortOrder: 6 },
  { code: 'category-others', name: '其他周边', parentCode: null, sortOrder: 7 },
  { code: 'acrylic-standee', name: '亚克力立牌', parentCode: 'category-acrylic', sortOrder: 11 },
  { code: 'acrylic-ornament', name: '亚克力摆件', parentCode: 'category-acrylic', sortOrder: 12 },
  { code: 'work-card', name: '工卡', parentCode: 'category-accessories', sortOrder: 13 },
  { code: 'bundle', name: '套组', parentCode: 'category-sets', sortOrder: 14 }
]

/** 现有二级品类归入一级分组的映射（按名称） */
const CATEGORY_PARENT_MAP: Record<string, string> = {
  亚克力立牌: 'category-acrylic',
  亚克力摆件: 'category-acrylic',
  亚克力挂件: 'category-acrylic',
  亚克力砖: 'category-acrylic',
  立绘立牌: 'category-acrylic',
  色纸: 'category-paper',
  明信片: 'category-paper',
  拍立得: 'category-paper',
  透卡: 'category-paper',
  贴纸: 'category-paper',
  纸夹相卡: 'category-paper',
  收藏卡: 'category-paper',
  抽拉卡: 'category-paper',
  镭射票: 'category-paper',
  海报: 'category-paper',
  便利贴: 'category-paper',
  工卡: 'category-accessories',
  织标挂件: 'category-accessories',
  项链: 'category-accessories',
  礼盒: 'category-sets',
  套组: 'category-sets',
  毛绒玩偶: 'category-plush-bags',
  果冻包: 'category-plush-bags',
  帆布包: 'category-plush-bags',
  手办: 'category-others',
  CD专辑: 'category-others',
  陶瓷杯: 'category-others',
  冰箱贴: 'category-others',
  鼠标垫: 'category-others',
  装饰画: 'category-others',
  纪念币: 'category-others'
}

/** 这些是跨主题的产品线/款型，不能当作官方主题复制到 themes，也不能在主题清理时被删掉 */
const PRODUCT_LINE_SERIES_NAMES = new Set([
  '编队立绘',
  '编队立牌',
  '头像双闪',
  '主题双闪',
  '头像摆件',
  '场景立绘立牌'
])

/** 已经被新品类替换掉的旧默认品类 code（只清理没被商品引用的） */
const OBSOLETE_CATEGORY_CODES = [
  'avatar-badge',
  'badge-special',
  'acrylic',
  'badge-team',
  'acrylic-charm',
  'color-paper',
  'plush-doll',
  'figure',
  'cards',
  'stationery'
]

const createUsersTableSql = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'R_USER',
  avatar_url TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);`

const createRolesTableSql = `
CREATE TABLE IF NOT EXISTS roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  permissions TEXT NOT NULL DEFAULT '[]',
  menus TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_builtin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);`

const createIpsTableSql = `
CREATE TABLE IF NOT EXISTS ips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at TEXT NOT NULL
);`

const createCategoriesTableSql = `
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_id INTEGER REFERENCES categories(id),
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);`

const createCharactersTableSql = `
CREATE TABLE IF NOT EXISTS characters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip_id INTEGER NOT NULL REFERENCES ips(id),
  name TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_characters_ip_name ON characters(ip_id, name);`

const createThemesTableSql = `
CREATE TABLE IF NOT EXISTS themes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip_id INTEGER NOT NULL REFERENCES ips(id),
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);`

const createInventoryTableSql = (tableName = 'inventory_items') => `
CREATE TABLE IF NOT EXISTS ${tableName} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip_id INTEGER NOT NULL REFERENCES ips(id),
  category_id INTEGER NOT NULL REFERENCES categories(id),
  theme_id INTEGER REFERENCES themes(id),
  style TEXT NOT NULL DEFAULT '',
  custom_name TEXT NOT NULL DEFAULT '',
  sku TEXT NOT NULL COLLATE NOCASE UNIQUE,
  image_url TEXT NOT NULL DEFAULT '',
  price REAL NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);`

const createSalesTableSql = `
CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  inventory_item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL DEFAULT 1,
  unit_price REAL NOT NULL DEFAULT 0,
  unit_cost REAL NOT NULL DEFAULT 0,
  total_amount REAL NOT NULL DEFAULT 0,
  channel TEXT NOT NULL DEFAULT '',
  buyer TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  sold_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sales_user_sold_at ON sales(user_id, sold_at);
CREATE INDEX IF NOT EXISTS idx_sales_item ON sales(inventory_item_id);`;

const createOperationLogsTableSql = `
CREATE TABLE IF NOT EXISTS operation_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  module TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL DEFAULT '',
  target_id INTEGER,
  target_name TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_operation_logs_created ON operation_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_operation_logs_module ON operation_logs(module);`

const createInventoryStocksTableSql = `
CREATE TABLE IF NOT EXISTS inventory_stocks (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  inventory_item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  stock INTEGER NOT NULL DEFAULT 0,
  in_inventory INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, inventory_item_id)
);`

const createInventorySaleStocksTableSql = `
CREATE TABLE IF NOT EXISTS inventory_sale_stocks (
  inventory_item_id INTEGER PRIMARY KEY REFERENCES inventory_items(id) ON DELETE CASCADE,
  stock INTEGER NOT NULL DEFAULT 0,
  in_inventory INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);`

const createPersonalCollectionStocksTableSql = `
CREATE TABLE IF NOT EXISTS personal_collection_stocks (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  inventory_item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL DEFAULT 1,
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, inventory_item_id)
);
CREATE INDEX IF NOT EXISTS idx_personal_collection_item ON personal_collection_stocks(inventory_item_id);`

const createInventoryItemCharactersTableSql = `
CREATE TABLE IF NOT EXISTS inventory_item_characters (
  inventory_item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  character_id INTEGER NOT NULL REFERENCES characters(id),
  is_primary INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (inventory_item_id, character_id)
);
CREATE INDEX IF NOT EXISTS idx_item_characters_character ON inventory_item_characters(character_id);`

type SqliteColumn = { name: string; type: string }

function getTableColumns(tableName: string): SqliteColumn[] {
  return sqlite.prepare(`PRAGMA table_info(${tableName})`).all() as SqliteColumn[]
}

function hasTable(tableName: string): boolean {
  return (
    sqlite
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(tableName) !== undefined
  )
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

function ensureDefaultCategories() {
  const now = new Date().toISOString()
  const selectByCode = sqlite.prepare('SELECT id FROM categories WHERE code = ?')
  const update = sqlite.prepare(
    'UPDATE categories SET parent_id = ?, name = ?, sort_order = ?, is_active = 1 WHERE id = ?'
  )
  const insert = sqlite.prepare(
    'INSERT INTO categories (parent_id, name, code, sort_order, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)'
  )
  const ids = new Map<string, number>()
  for (const item of DEFAULT_CATEGORIES) {
    const parentId = item.parentCode ? (ids.get(item.parentCode) ?? null) : null
    const existing = selectByCode.get(item.code) as { id: number } | undefined
    if (existing) {
      update.run(parentId, item.name, item.sortOrder, existing.id)
      ids.set(item.code, existing.id)
      continue
    }
    const result = insert.run(parentId, item.name, item.code, item.sortOrder, now)
    ids.set(item.code, Number(result.lastInsertRowid))
  }
}

/** 清理不再使用的旧默认品类；如果还有旧商品引用它们则保留，避免破坏外键 */
function pruneObsoleteCategories() {
  const placeholders = OBSOLETE_CATEGORY_CODES.map(() => '?').join(', ')
  sqlite
    .prepare(
      `DELETE FROM categories WHERE code IN (${placeholders}) AND id NOT IN (SELECT DISTINCT category_id FROM inventory_items)`
    )
    .run(...OBSOLETE_CATEGORY_CODES)
}

/** 把历史上的「吧唧 / 头像吧唧 / 特殊吧唧」商品统一归到「徽章」品类，并删除旧的吧唧品类 */
function migrateLegacyBadgeCategories() {
  const target = sqlite
    .prepare("SELECT id FROM categories WHERE code = 'category-badges'")
    .get() as { id: number } | undefined
  if (!target) return
  const oldRows = sqlite
    .prepare("SELECT id FROM categories WHERE code IN ('badge', 'avatar-badge', 'badge-special')")
    .all() as Array<{ id: number }>
  if (oldRows.length === 0) return
  const move = sqlite.prepare('UPDATE inventory_items SET category_id = ? WHERE category_id = ?')
  const remove = sqlite.prepare('DELETE FROM categories WHERE id = ?')
  sqlite.transaction(() => {
    for (const row of oldRows) {
      if (row.id === target.id) continue
      move.run(target.id, row.id)
      remove.run(row.id)
    }
  })()
}

/** 补齐一级分组品类，并把尚未归组的二级品类按名称挂到对应一级分组下 */
function ensureCategoryHierarchy() {
  const now = new Date().toISOString()
  const selectByCode = sqlite.prepare('SELECT id FROM categories WHERE code = ?')
  const insert = sqlite.prepare(
    'INSERT INTO categories (parent_id, name, code, sort_order, is_active, created_at) VALUES (NULL, ?, ?, ?, 1, ?)'
  )
  const parentCodeIds = new Map<string, number>()
  for (const item of DEFAULT_CATEGORIES.filter((c) => c.parentCode === null)) {
    const existing = selectByCode.get(item.code) as { id: number } | undefined
    if (existing) {
      parentCodeIds.set(item.code, existing.id)
    } else {
      const result = insert.run(item.name, item.code, item.sortOrder, now)
      parentCodeIds.set(item.code, Number(result.lastInsertRowid))
    }
  }
  const selectByName = sqlite.prepare('SELECT id FROM categories WHERE name = ?')
  const updateParent = sqlite.prepare(
    'UPDATE categories SET parent_id = ? WHERE id = ? AND parent_id IS NULL'
  )
  for (const [name, parentCode] of Object.entries(CATEGORY_PARENT_MAP)) {
    const parentId = parentCodeIds.get(parentCode)
    const row = selectByName.get(name) as { id: number } | undefined
    if (parentId != null && row) updateParent.run(parentId, row.id)
  }
}

/** 旧库 inventory_items 可能没有 theme_id 列，自动补列 */
function ensureInventoryThemeColumn() {
  const columns = getTableColumns('inventory_items')
  if (columns.length > 0 && !columns.some((column) => column.name === 'theme_id')) {
    sqlite.exec('ALTER TABLE inventory_items ADD COLUMN theme_id INTEGER REFERENCES themes(id)')
  }
}

/**
 * 初始化主题字典并迁移历史数据：
 * 1. 旧系列的每个名称都先建一个同名主题，避免历史主题信息丢失；
 * 2. 已有商品若还没有主题，则把原来的 series 名称填入 theme；
 * 3. 之前从深空映像 / 琉光彩影 / 玄方万象 / 鎏金浮影 并入「编队立绘」的立牌，补回原主题。
 */
function migrateThemes() {
  if (!hasTable('series')) return
  const now = new Date().toISOString()
  const insertTheme = sqlite.prepare(`
    INSERT INTO themes (ip_id, name, code, sort_order, is_active, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `)
  const existsThemeCode = sqlite.prepare('SELECT id FROM themes WHERE code = ?')
  const existsThemeName = sqlite.prepare('SELECT id FROM themes WHERE ip_id = ? AND name = ?')
  const seriesRows = sqlite
    .prepare('SELECT id, ip_id, name, code, sort_order, is_active, created_at FROM series')
    .all() as Array<{
    id: number
    ip_id: number
    name: string
    code: string
    sort_order: number
    is_active: number
    created_at: string
  }>
  const themeIdBySeriesId = new Map<number, number>()
  for (const row of seriesRows) {
    if (PRODUCT_LINE_SERIES_NAMES.has(row.name)) continue
    let theme = existsThemeName.get(row.ip_id, row.name) as { id: number } | undefined
    if (!theme) {
      const code = `theme-${row.code}`
      if (!existsThemeCode.get(code)) {
        const res = insertTheme.run(row.ip_id, row.name, code, row.sort_order, row.is_active, row.created_at || now)
        theme = { id: Number(res.lastInsertRowid) }
      } else {
        theme = sqlite.prepare('SELECT id FROM themes WHERE code = ?').get(code) as { id: number } | undefined
      }
    }
    if (theme) themeIdBySeriesId.set(row.id, theme.id)
  }

  // 已有商品：未设置主题的先用当前系列同名主题保住原信息
  const updateFromSeries = sqlite.prepare(`
    UPDATE inventory_items
    SET theme_id = (
      SELECT th.id FROM themes th
      WHERE th.ip_id = inventory_items.ip_id
        AND th.name = (
          SELECT s.name FROM series s WHERE s.id = inventory_items.series_id
        )
      LIMIT 1
    )
    WHERE theme_id IS NULL AND series_id IS NOT NULL
  `)
  updateFromSeries.run()

  // 之前并入编队立绘的立牌：补回原官方主题
  const movedThemeMap: Array<[string, number[]]> = [
    ['深空映像', [84, 86, 87, 103, 104, 105, 106, 179, 180, 181]],
    ['琉光彩影', [128, 129, 146, 147, 191, 587, 588, 589, 590, 591]],
    ['玄方万象', [91, 92, 192, 193, 585, 586]],
    ['鎏金浮影', [7]]
  ]
  const bianduiSeries = sqlite
    .prepare(
      "SELECT id FROM series WHERE name IN ('编队立牌', '编队立绘') AND ip_id = ? ORDER BY id LIMIT 1"
    )
    .get(getIpIdByName('鸣潮')) as { id: number } | undefined
  if (bianduiSeries) {
    const updateTheme = sqlite.prepare('UPDATE inventory_items SET theme_id = ? WHERE id = ? AND series_id = ?')
    sqlite.transaction(() => {
      for (const [themeName, ids] of movedThemeMap) {
        const theme = sqlite
          .prepare("SELECT id FROM themes WHERE name = ? AND ip_id = ?")
          .get(themeName, getIpIdByName('鸣潮')) as { id: number } | undefined
        if (!theme) continue
        for (const id of ids) updateTheme.run(theme.id, id, bianduiSeries.id)
      }
    })()
  }
}

function getCategoryIdByName(name: string): number {
  const row = sqlite
    .prepare('SELECT id FROM categories WHERE name = ? ORDER BY parent_id IS NOT NULL, id LIMIT 1')
    .get(name) as { id: number } | undefined
  if (!row) throw new Error(`未找到品类：${name}`)
  return row.id
}

/** 旧版 inventory_items.category 里是文本；不在预置品类里就自动补一条一级品类 */
function getOrCreateLegacyCategoryId(name: string): number {
  const existing = sqlite
    .prepare('SELECT id FROM categories WHERE name = ? ORDER BY parent_id IS NOT NULL, id LIMIT 1')
    .get(name) as { id: number } | undefined
  if (existing) return existing.id
  const code = `legacy-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  const result = sqlite
    .prepare(
      'INSERT INTO categories (parent_id, name, code, sort_order, is_active, created_at) VALUES (NULL, ?, ?, 99, 1, ?)'
    )
    .run(name, code, new Date().toISOString())
  return Number(result.lastInsertRowid)
}

/** 旧库 users 表可能没有 avatar_url 列，自动补列 */
function ensureUsersAvatarColumn() {
  const columns = getTableColumns('users')
  if (!columns.some((column) => column.name === 'avatar_url')) {
    sqlite.exec("ALTER TABLE users ADD COLUMN avatar_url TEXT NOT NULL DEFAULT ''")
  }
}



function ensureSalesUnitCostColumn() {
  const columns = getTableColumns('sales')
  if (!columns.some((column) => column.name === 'unit_cost')) {
    sqlite.exec("ALTER TABLE sales ADD COLUMN unit_cost REAL NOT NULL DEFAULT 0")
  }
}

/** 旧库的 characters 表可能没有 version 列，自动补列 */
function ensureCharactersVersionColumn() {
  const columns = getTableColumns('characters')
  if (!columns.some((column) => column.name === 'version')) {
    sqlite.exec("ALTER TABLE characters ADD COLUMN version TEXT NOT NULL DEFAULT ''")
  }
}

/**
 * 写入《鸣潮》1.0–4.0 完整角色名单（63 条，含漂泊者各属性形态）。
 * 已存在的同名角色只更新 version / sort_order，不会破坏已有的商品角色关联。
 */
function ensureDefaultCharacters() {
  const mochaoId = getIpIdByName('鸣潮')
  const now = new Date().toISOString()
  const select = sqlite.prepare('SELECT id FROM characters WHERE ip_id = ? AND name = ?')
  const update = sqlite.prepare(
    'UPDATE characters SET version = ?, sort_order = ?, is_active = 1 WHERE id = ?'
  )
  const insert = sqlite.prepare(
    'INSERT INTO characters (ip_id, name, version, sort_order, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)'
  )
  for (const character of seedCharacters) {
    const existing = select.get(mochaoId, character.name) as { id: number } | undefined
    if (existing) {
      update.run(character.version, character.sortOrder, existing.id)
    } else {
      insert.run(mochaoId, character.name, character.version, character.sortOrder, now)
    }
  }
}

function getOrCreateCharacterId(ipId: number, name: string): number {
  const existing = sqlite
    .prepare('SELECT id FROM characters WHERE ip_id = ? AND name = ?')
    .get(ipId, name) as { id: number } | undefined
  if (existing) return existing.id
  // 新增周边时自动补建的角色排在同 IP 已有角色之后，避免以 sort_order=0 冲到最前面
  const next = sqlite
    .prepare('SELECT coalesce(max(sort_order), 0) + 1 AS sortOrder FROM characters WHERE ip_id = ?')
    .get(ipId) as { sortOrder: number }
  const result = sqlite
    .prepare(
      'INSERT INTO characters (ip_id, name, sort_order, is_active, created_at) VALUES (?, ?, ?, 1, ?)'
    )
    .run(ipId, name, next.sortOrder, new Date().toISOString())
  return Number(result.lastInsertRowid)
}

/**
 * 同步一个商品的角色关联：
 * roleText 支持「今汐 / 守岸人 / 椿」这种用斜杠、顿号、逗号分隔的字符串；
 * 不存在的角色自动加入 characters 字典。
 */
export function syncItemCharacters(itemId: number, ipId: number, roleText: string) {
  sqlite.prepare('DELETE FROM inventory_item_characters WHERE inventory_item_id = ?').run(itemId)
  const names = roleText
    .split(/[\/、,，]/)
    .map((name) => name.trim())
    .filter(Boolean)
  const insertLink = sqlite.prepare(
    'INSERT OR IGNORE INTO inventory_item_characters (inventory_item_id, character_id, is_primary, sort_order) VALUES (?, ?, ?, ?)'
  )
  names.forEach((name, index) => {
    const characterId = getOrCreateCharacterId(ipId, name)
    insertLink.run(itemId, characterId, index === 0 ? 1 : 0, index)
  })
}

/**
 * 迁移旧版 inventory_items：
 * - 旧版 category(TEXT) → category_id(FK categories)
 * - 旧版 role(TEXT) → inventory_item_characters + characters
 * - 新增 series_id(FK series)，并丢弃旧的 spec / safety_stock / version 字段
 * 迁移保留所有业务字段与原 rowid 顺序。
 */
function migrateInventorySchemaIfNeeded() {
  const columns = getTableColumns('inventory_items')
  if (columns.length === 0) {
    sqlite.exec(createInventoryTableSql())
    sqlite.exec(createInventoryItemCharactersTableSql)
    sqlite.exec(createInventoryStocksTableSql)
    return
  }

  const names = columns.map((column) => column.name)
  const normalizedRelation =
    names.includes('category_id') && !names.includes('category') && !names.includes('role')

  // 已经是规范化结构（带角色中间表），只是还留着要删除的旧字段：
  // 直接用 DROP COLUMN 删列，不能重建表，否则会破坏角色中间表的外键和关联。
  if (normalizedRelation) {
    const removedColumns = ['spec', 'safety_stock', 'version', 'name', 'location'].filter((name) =>
      names.includes(name)
    )
    const needsImageUrl = !names.includes('image_url')
    if (removedColumns.length > 0 || needsImageUrl) {
      sqlite.transaction(() => {
        for (const columnName of removedColumns) {
          sqlite.exec(`ALTER TABLE inventory_items DROP COLUMN ${columnName}`)
        }
        if (needsImageUrl) {
          sqlite.exec("ALTER TABLE inventory_items ADD COLUMN image_url TEXT NOT NULL DEFAULT ''")
        }
      })()
    }
    sqlite.exec(createInventoryStocksTableSql)
    migrateInventoryStocksFromLegacyColumns()
    return
  }

  sqlite.transaction(() => {
    const oldRows = sqlite
      .prepare('SELECT rowid AS __rowid, * FROM inventory_items ORDER BY rowid')
      .all() as Array<Record<string, unknown>>

    sqlite.exec('ALTER TABLE inventory_items RENAME TO inventory_items_legacy')
    sqlite.exec(createInventoryTableSql())
    // 必须在重建 inventory_items 之后、写入角色关联之前建好中间表
    sqlite.exec(createInventoryItemCharactersTableSql)
    sqlite.exec(createInventoryStocksTableSql)
    const ownerId = getDefaultOwnerUserId()
    const insert = sqlite.prepare(`
      INSERT INTO inventory_items
        (ip_id, category_id, sku, price, note, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    const insertStock = sqlite.prepare(
      'INSERT OR REPLACE INTO inventory_stocks (user_id, inventory_item_id, stock, updated_at) VALUES (?, ?, ?, ?)'
    )

    for (const row of oldRows) {
      const ipId = Number(row.ip_id ?? getOrCreateIpId(String(row.ip ?? '').trim() || UNCATEGORIZED_IP))
      const categoryId = Number(
        row.category_id ??
          getOrCreateLegacyCategoryId(String(row.category ?? '').trim() || '未分类')
      )
      const result = insert.run(
        ipId,
        categoryId,
        row.sku,
        row.price,
        row.note ?? '',
        row.created_at,
        row.updated_at
      )
      const itemId = Number(result.lastInsertRowid)
      const stockOwnerId = row.user_id == null ? ownerId : Number(row.user_id)
      insertStock.run(stockOwnerId, itemId, Number(row.stock ?? 0), row.updated_at ?? new Date().toISOString())
      syncItemCharacters(itemId, ipId, String(row.role ?? ''))
    }
    sqlite.exec('DROP TABLE inventory_items_legacy')
  })()
}

/**
 * 给旧版 inventory_stocks 补 in_inventory 列。
 * 旧数据中 stock > 0 的记录视为已加入库存列表；stock = 0 的历史占位记录保持未加入，
 * 避免公共周边档案在从未入库时就被统计成“售罄”。
 */
function ensureInventoryStockTrackingColumn() {
  const columns = getTableColumns('inventory_stocks')
  if (!columns.some((column) => column.name === 'in_inventory')) {
    sqlite.exec('ALTER TABLE inventory_stocks ADD COLUMN in_inventory INTEGER NOT NULL DEFAULT 0')
  }
  sqlite
    .prepare('UPDATE inventory_stocks SET in_inventory = 1 WHERE stock > 0 AND in_inventory = 0')
    .run()
}

/** 上一版库存按账号归属：把库存数量搬到 inventory_stocks，并移除旧的 user_id / stock 列 */
function migrateInventoryStocksFromLegacyColumns() {
  const names = getTableColumns('inventory_items').map((column) => column.name)
  const hasUserId = names.includes('user_id')
  const hasStock = names.includes('stock')
  if (!hasUserId && !hasStock) return

  const ownerFallback = getDefaultOwnerUserId()
  const rows = sqlite
    .prepare(
      `SELECT id, ${hasUserId ? 'user_id, ' : ''}${hasStock ? 'stock, ' : ''}updated_at FROM inventory_items`
    )
    .all() as Array<{
    id: number
    user_id?: number | null
    stock?: number | null
    updated_at: string
  }>
  const insertStock = sqlite.prepare(`
    INSERT INTO inventory_stocks (user_id, inventory_item_id, stock, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, inventory_item_id) DO UPDATE SET
      stock = excluded.stock,
      updated_at = excluded.updated_at
  `)

  sqlite.transaction(() => {
    for (const row of rows) {
      insertStock.run(
        row.user_id ?? ownerFallback,
        row.id,
        Number(row.stock ?? 0),
        row.updated_at ?? new Date().toISOString()
      )
    }
    if (hasUserId) sqlite.exec('ALTER TABLE inventory_items DROP COLUMN user_id')
    if (hasStock) sqlite.exec('ALTER TABLE inventory_items DROP COLUMN stock')
  })()
}

function seedUsers() {
  const { count } = sqlite.prepare('SELECT COUNT(*) AS count FROM users').get() as {
    count: number
  }
  if (count > 0) return

  // 默认管理员账号（上线前请修改密码）
  const defaultUsers = [
    { username: 'admin', displayName: '仓库管理员', role: 'R_ADMIN' }
  ]
  const passwordHash = bcrypt.hashSync('123456', 10)
  const insert = sqlite.prepare(
    'INSERT INTO users (username, password_hash, display_name, role, created_at) VALUES (?, ?, ?, ?, ?)'
  )
  const now = new Date().toISOString()
  const run = sqlite.transaction(() => {
    for (const item of defaultUsers) {
      insert.run(item.username, passwordHash, item.displayName, item.role, now)
    }
  })
  run()
}

/** 旧库 roles 表可能没有 menus 列，自动补列（NULL 表示旧数据，稍后迁移默认菜单权限） */
function ensureRolesMenusColumn() {
  const columns = getTableColumns('roles')
  if (!columns.some((column) => column.name === 'menus')) {
    sqlite.exec('ALTER TABLE roles ADD COLUMN menus TEXT')
  }
}

/** 给上线前已存在的角色补充默认菜单权限；之后角色管理里保存的空菜单不会被再次覆盖 */
function migrateLegacyRoleMenus() {
  const rows = sqlite
    .prepare('SELECT id, code FROM roles WHERE menus IS NULL')
    .all() as Array<{ id: number; code: string }>
  if (rows.length === 0) return
  const update = sqlite.prepare('UPDATE roles SET menus = ? WHERE id = ?')
  sqlite.transaction(() => {
    for (const row of rows) {
      const menus =
        BUILTIN_ROLE_DEFAULT_MENUS[row.code] ?? BUILTIN_ROLE_DEFAULT_MENUS.R_USER
      update.run(JSON.stringify(menus), row.id)
    }
  })()
}

/** 旧版角色权限只有 6 项：有 merch:edit 的角色补上拆分出来的 inventory:edit / sales:edit */
function migrateLegacyRolePermissions() {
  const rows = sqlite
    .prepare('SELECT id, permissions FROM roles')
    .all() as Array<{ id: number; permissions: string }>
  const update = sqlite.prepare('UPDATE roles SET permissions = ? WHERE id = ?')
  sqlite.transaction(() => {
    for (const row of rows) {
      let parsed: unknown
      try {
        parsed = JSON.parse(row.permissions)
      } catch {
        continue
      }
      if (!Array.isArray(parsed)) continue
      const before = JSON.stringify(normalizePermissions(parsed))
      const migrated = migrateLegacyPermissions(row.permissions)
      if (before !== JSON.stringify(migrated)) {
        update.run(JSON.stringify(migrated), row.id)
      }
    }
  })()
}

/**
 * 一次性迁移：库存管理按钮权限拆分后，为已有角色保留“移除库存”和库存页“售出”能力。
 * 使用 SQLite user_version 标记执行状态，避免重启时覆盖管理员后续的权限调整。
 */
function migrateInventoryButtonPermissionsOnce() {
  const version = Number(sqlite.pragma('user_version', { simple: true }))
  if (version >= 1) return
  const rows = sqlite
    .prepare('SELECT id, permissions FROM roles')
    .all() as Array<{ id: number; permissions: string }>
  const update = sqlite.prepare('UPDATE roles SET permissions = ? WHERE id = ?')
  sqlite.transaction(() => {
    for (const row of rows) {
      const migrated = migrateInventoryButtonPermissions(row.permissions)
      if (migrated.length > 0) {
        update.run(JSON.stringify(migrated), row.id)
      }
    }
  })()
  sqlite.pragma('user_version = 1')
}

/**
 * 一次性迁移：「我的库存」独立成菜单权限后，原来拥有「库存管理」菜单的角色
 * 自动补上「我的库存」菜单，保持升级前的可见范围不变。
 */
function migrateCollectionMenuOnce() {
  const version = Number(sqlite.pragma('user_version', { simple: true }))
  if (version >= 2) return
  const rows = sqlite
    .prepare('SELECT id, menus FROM roles')
    .all() as Array<{ id: number; menus: string | null }>
  const update = sqlite.prepare('UPDATE roles SET menus = ? WHERE id = ?')
  sqlite.transaction(() => {
    for (const row of rows) {
      if (!row.menus) continue
      let parsed: unknown
      try {
        parsed = JSON.parse(row.menus)
      } catch {
        continue
      }
      if (!Array.isArray(parsed)) continue
      const menus = parsed.map(String)
      if (!menus.includes('menu:inventory') || menus.includes('menu:collection')) continue
      update.run(JSON.stringify(normalizeMenus([...menus, 'menu:collection'])), row.id)
    }
  })()
  sqlite.pragma('user_version = 2')
}

/**
 * 一次性迁移：首次创建操作日志表时，为已有的内置管理员角色补上「操作日志」菜单，
 * 之后管理员在角色管理里自行调整不会被再次覆盖。
 */
function grantLogsMenuOnce(hadLogsTable: boolean) {
  if (hadLogsTable) return
  const rows = sqlite
    .prepare("SELECT id, menus FROM roles WHERE code IN ('R_SUPER', 'R_ADMIN')")
    .all() as Array<{ id: number; menus: string | null }>
  const update = sqlite.prepare('UPDATE roles SET menus = ? WHERE id = ?')
  sqlite.transaction(() => {
    for (const row of rows) {
      if (!row.menus) continue
      let parsed: unknown
      try {
        parsed = JSON.parse(row.menus)
      } catch {
        continue
      }
      if (!Array.isArray(parsed)) continue
      const menus = parsed.map(String)
      if (menus.includes('menu:logs')) continue
      menus.push('menu:logs')
      update.run(JSON.stringify(menus), row.id)
    }
  })()
}

/** 内置角色：已存在的不覆盖后台修改过的权限配置 */
function seedDefaultRoles() {
  const insert = sqlite.prepare(
    'INSERT OR IGNORE INTO roles (code, name, description, permissions, menus, sort_order, is_builtin, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)'
  )
  const now = new Date().toISOString()
  const defaults = [
    {
      code: 'R_SUPER',
      name: '超级管理员',
      description: '系统最高权限，固定拥有全部权限',
      permissions: [...BUTTON_PERMISSIONS],
      menus: [...BUILTIN_ROLE_DEFAULT_MENUS.R_SUPER],
      sortOrder: 1
    },
    {
      code: 'R_ADMIN',
      name: '管理员',
      description: '负责周边、库存、资料与账号权限管理',
      permissions: [...BUTTON_PERMISSIONS],
      menus: [...BUILTIN_ROLE_DEFAULT_MENUS.R_ADMIN],
      sortOrder: 2
    },
    {
      code: 'R_USER',
      name: '普通用户',
      description: '只读账号，可查看库存和售出记录',
      permissions: [],
      menus: [...BUILTIN_ROLE_DEFAULT_MENUS.R_USER],
      sortOrder: 3
    }
  ]
  for (const role of defaults) {
    insert.run(
      role.code,
      role.name,
      role.description,
      JSON.stringify(role.permissions),
      JSON.stringify(role.menus),
      role.sortOrder,
      now
    )
  }
}

/** 旧库存没有所有者时，归到管理员账号（没有管理员则归第一个账号） */
function getDefaultOwnerUserId(): number {
  const row = sqlite
    .prepare("SELECT id FROM users ORDER BY CASE WHEN role = 'R_ADMIN' THEN 0 ELSE 1 END, id LIMIT 1")
    .get() as { id: number } | undefined
  if (!row) throw new Error('没有可用的用户账号，无法确定库存归属')
  return row.id
}

/** 旧库 users 表可能还有 email 字段，自动删除（保留账号数据） */
function migrateUsersRemoveEmail() {
  const columns = getTableColumns('users')
  if (columns.some((column) => column.name === 'email')) {
    sqlite.exec('ALTER TABLE users DROP COLUMN email')
  }
}

/** 写入示例周边档案（16 款《鸣潮》周边），并同步角色关联；不默认加入任何账号的库存列表 */
function insertSeedInventoryWithCharacters() {
  const insert = sqlite.prepare(`
    INSERT INTO inventory_items
      (ip_id, category_id, sku, image_url, price, note, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)
  for (const item of seedInventory) {
    const ipId = getIpIdByName(item.ip)
    const categoryId = getCategoryIdByName(item.category)
    const result = insert.run(
      ipId,
      categoryId,
      item.sku,
      item.imageUrl,
      item.price,
      item.note,
      item.createdAt,
      item.updatedAt
    )
    const itemId = Number(result.lastInsertRowid)
    syncItemCharacters(itemId, ipId, item.role)
  }
}

/**
 * 一次性迁移：升级到「公共可出售库存 + 个人收藏库存」时，把旧版按账号分开的库存记录
 * 原样迁入各账号的个人收藏（旧数据视为个人收藏），公共可出售库存保持为空。
 */
function migrateLegacyStocksToPersonalCollection(hadCollectionTable: boolean) {
  if (hadCollectionTable) return
  const rows = sqlite
    .prepare(
      'SELECT user_id, inventory_item_id, stock, updated_at FROM inventory_stocks WHERE in_inventory = 1 OR stock > 0'
    )
    .all() as Array<{
    user_id: number
    inventory_item_id: number
    stock: number
    updated_at: string | null
  }>
  if (rows.length === 0) return
  const insert = sqlite.prepare(`
    INSERT OR IGNORE INTO personal_collection_stocks
      (user_id, inventory_item_id, quantity, note, updated_at)
    VALUES (?, ?, ?, '', ?)
  `)
  const now = new Date().toISOString()
  sqlite.transaction(() => {
    for (const row of rows) {
      insert.run(
        row.user_id,
        row.inventory_item_id,
        Math.max(1, Number(row.stock ?? 1)),
        row.updated_at ?? now
      )
    }
  })()
}

/**
 * 清理历史遗留的主题型「款型」：
 * - 旧版曾把官方主题名复制进款型字典；主题名只应保留在主题字典，商品只挂主题；
 * - 深空映像 / 琉光彩影 / 玄方万象 / 鎏金浮影 的吧唧实际属于「主题双闪」产品线，
 *   合并到主题双闪款型，对应主题保留在主题字段。
 */
const THEME_SERIES_MERGE_INTO: Record<string, string> = {
  深空映像: '主题双闪',
  琉光彩影: '主题双闪',
  玄方万象: '主题双闪',
  鎏金浮影: '主题双闪'
}

function cleanupThemeNamedSeries() {
  if (!hasTable('series')) return
  const seriesRows = sqlite
    .prepare('SELECT id, ip_id, name FROM series')
    .all() as Array<{ id: number; ip_id: number; name: string }>
  if (seriesRows.length === 0) return

  const findTheme = sqlite.prepare(
    'SELECT id FROM themes WHERE ip_id = ? AND name = ? ORDER BY id LIMIT 1'
  )
  const findSeries = sqlite.prepare(
    'SELECT id FROM series WHERE ip_id = ? AND name = ? ORDER BY id LIMIT 1'
  )
  const moveToProductLine = sqlite.prepare(
    'UPDATE inventory_items SET series_id = ?, theme_id = COALESCE(theme_id, ?) WHERE series_id = ?'
  )
  const detachToThemeOnly = sqlite.prepare(
    'UPDATE inventory_items SET series_id = NULL, theme_id = COALESCE(theme_id, ?) WHERE series_id = ?'
  )
  const deleteSeries = sqlite.prepare('DELETE FROM series WHERE id = ?')

  sqlite.transaction(() => {
    for (const row of seriesRows) {
      if (PRODUCT_LINE_SERIES_NAMES.has(row.name)) continue
      const theme = findTheme.get(row.ip_id, row.name) as { id: number } | undefined
      if (!theme) continue

      const targetName = THEME_SERIES_MERGE_INTO[row.name]
      const target = targetName
        ? (findSeries.get(row.ip_id, targetName) as { id: number } | undefined)
        : undefined
      if (target && target.id !== row.id) {
        moveToProductLine.run(target.id, theme.id, row.id)
      } else {
        detachToThemeOnly.run(theme.id, row.id)
      }
      deleteSeries.run(row.id)
    }
  })()
}

/** 按树的前序顺序重排所有品类 sortOrder，保证三级品类在列表中紧跟父级 */
function reorderCategoriesPreOrder() {
  const rows = sqlite
    .prepare('SELECT id, parent_id, sort_order FROM categories ORDER BY sort_order, id')
    .all() as Array<{ id: number; parent_id: number | null; sort_order: number }>
  const rowIds = new Set(rows.map((row) => row.id))
  const childrenByParent = new Map<number | null, Array<{ id: number; sort_order: number }>>()
  for (const row of rows) {
    const parentId = row.parent_id != null && rowIds.has(row.parent_id) ? row.parent_id : null
    const list = childrenByParent.get(parentId) ?? []
    list.push({ id: row.id, sort_order: row.sort_order })
    childrenByParent.set(parentId, list)
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
  }
  const ordered: number[] = []
  const visited = new Set<number>()
  const walk = (parentId: number | null) => {
    for (const child of childrenByParent.get(parentId) ?? []) {
      if (visited.has(child.id)) continue
      visited.add(child.id)
      ordered.push(child.id)
      walk(child.id)
    }
  }
  walk(null)
  for (const row of rows) {
    if (visited.has(row.id)) continue
    visited.add(row.id)
    ordered.push(row.id)
    walk(row.id)
  }
  const update = sqlite.prepare('UPDATE categories SET sort_order = ? WHERE id = ?')
  sqlite.transaction(() => {
    ordered.forEach((id, index) => update.run(index + 1, id))
  })()
}

/**
 * 一次性迁移：把独立 series（款型）下沉为 categories 的第三级。
 * - 每个款型按其商品当前所属品类挂到对应品类下成为子品类；
 * - 引用该款型的商品改为直接引用新的子品类；
 * - 删除 inventory_items.series_id 列与 series 表。
 */
function migrateSeriesToCategories() {
  const hasSeriesTable = hasTable('series')
  const hasSeriesColumn = getTableColumns('inventory_items').some((column) => column.name === 'series_id')
  if (!hasSeriesTable && !hasSeriesColumn) return

  const now = new Date().toISOString()
  if (hasSeriesTable && hasSeriesColumn) {
    const seriesRows = sqlite
      .prepare('SELECT id, name, code, sort_order, is_active, created_at FROM series ORDER BY sort_order, id')
      .all() as Array<{
      id: number
      name: string
      code: string
      sort_order: number
      is_active: number
      created_at: string
    }>
    const findParent = sqlite.prepare(`
      SELECT category_id AS categoryId
      FROM inventory_items
      WHERE series_id = ?
      GROUP BY category_id
      ORDER BY COUNT(*) DESC, category_id ASC
      LIMIT 1
    `)
    const existsCode = sqlite.prepare('SELECT id FROM categories WHERE code = ?')
    const existsChild = sqlite.prepare(
      'SELECT id FROM categories WHERE parent_id = ? AND name = ? ORDER BY id LIMIT 1'
    )
    const insertCategory = sqlite.prepare(`
      INSERT INTO categories (parent_id, name, code, sort_order, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    const moveItems = sqlite.prepare(
      'UPDATE inventory_items SET category_id = ?, series_id = NULL WHERE series_id = ?'
    )
    sqlite.transaction(() => {
      for (const row of seriesRows) {
        const parent = findParent.get(row.id) as { categoryId: number } | undefined
        if (!parent) continue
        const existing = existsChild.get(parent.categoryId, row.name) as { id: number } | undefined
        let targetId: number
        if (existing) {
          targetId = existing.id
        } else {
          let code = `series-${row.code}`
          let suffix = 1
          while (existsCode.get(code)) code = `series-${row.code}-${suffix++}`
          const result = insertCategory.run(
            parent.categoryId,
            row.name,
            code,
            row.sort_order,
            row.is_active,
            row.created_at || now
          )
          targetId = Number(result.lastInsertRowid)
        }
        moveItems.run(targetId, row.id)
      }
    })()
  }

  if (hasSeriesColumn) {
    sqlite.exec('ALTER TABLE inventory_items DROP COLUMN series_id')
  }
  if (hasSeriesTable) {
    sqlite.exec('DROP TABLE series')
  }
  reorderCategoriesPreOrder()
}

/** 给旧库 inventory_items 补 style（款式）字段 */
function ensureInventoryStyleColumn() {
  const columns = getTableColumns('inventory_items')
  if (columns.length > 0 && !columns.some((column) => column.name === 'style')) {
    sqlite.exec("ALTER TABLE inventory_items ADD COLUMN style TEXT NOT NULL DEFAULT ''")
  }
}

/** 给旧库 inventory_items 补 custom_name（自定义商品名称）字段 */
function ensureInventoryCustomNameColumn() {
  const columns = getTableColumns('inventory_items')
  if (columns.length > 0 && !columns.some((column) => column.name === 'custom_name')) {
    sqlite.exec("ALTER TABLE inventory_items ADD COLUMN custom_name TEXT NOT NULL DEFAULT ''")
  }
}

/** 销售状态已下线：旧库 inventory_items 如仍带 status 列则删除 */
function removeInventoryStatusColumn() {
  const columns = getTableColumns('inventory_items')
  if (columns.some((column) => column.name === 'status')) {
    sqlite.exec('ALTER TABLE inventory_items DROP COLUMN status')
  }
}

/** 建表 + 数据迁移 + 首次启动时写入默认管理员、字典和示例库存 */
export function initDatabase() {
  const hadInventoryTable =
    sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'inventory_items'").get() !==
    undefined
  const hadLogsTable =
    sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'operation_logs'").get() !==
    undefined
  const hadCollectionTable =
    sqlite
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'personal_collection_stocks'")
      .get() !== undefined
  sqlite.exec(createUsersTableSql)
  sqlite.exec(createRolesTableSql)
  ensureRolesMenusColumn()
  migrateUsersRemoveEmail()
  ensureUsersAvatarColumn()
  // 库存需要按用户归属，先保证默认管理员账号已存在，迁移旧库存时才能补 user_id
  seedUsers()
  seedDefaultRoles()
  migrateLegacyRoleMenus()
  migrateLegacyRolePermissions()
  migrateInventoryButtonPermissionsOnce()
  migrateCollectionMenuOnce()
  grantLogsMenuOnce(hadLogsTable)
  sqlite.exec(createOperationLogsTableSql)
  sqlite.exec(createIpsTableSql)
  sqlite.exec(createCategoriesTableSql)
  sqlite.exec(createCharactersTableSql)
  sqlite.exec(createThemesTableSql)
  seedDefaultIps()
  // 默认字典只在全新数据库首次启动时写入；用户删除/改过的数据不能在重启时被“复活”
  const isFreshDatabase = !hadInventoryTable
  if (isFreshDatabase) {
    ensureDefaultCategories()
  }
  migrateInventorySchemaIfNeeded()
  ensureInventoryStyleColumn()
  ensureInventoryThemeColumn()
  ensureInventoryCustomNameColumn()
  removeInventoryStatusColumn()
  ensureInventoryStockTrackingColumn()
  ensureCategoryHierarchy()
  migrateLegacyBadgeCategories()
  pruneObsoleteCategories()
  migrateThemes()
  migrateSeriesToCategories()
  sqlite.exec(createInventorySaleStocksTableSql)
  sqlite.exec(createPersonalCollectionStocksTableSql)
  migrateLegacyStocksToPersonalCollection(hadCollectionTable)
  sqlite.exec(createInventoryItemCharactersTableSql)
  sqlite.exec(createSalesTableSql)
  ensureSalesUnitCostColumn()
  ensureCharactersVersionColumn()
  if (isFreshDatabase) ensureDefaultCharacters()

  // 只有全新数据库才写入示例库存；用户清空库存后重启不会自动把示例数据灌回来
  if (isFreshDatabase) insertSeedInventoryWithCharacters()
}

export function closeDatabase() {
  sqlite.close()
}
