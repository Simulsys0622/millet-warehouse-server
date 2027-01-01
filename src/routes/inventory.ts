import type { FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { and, eq, getTableColumns, inArray, isNull, sql, type SQL } from 'drizzle-orm'
import {
  db,
  getOrCreateIpId,
  sqlite,
  syncItemCharacters
} from '../db/index.js'
import {
  categories,
  characters,
  inventoryItemCharacters,
  inventoryItems,
  inventorySaleStocks,
  ips,
  personalCollectionStocks,
  series as seriesTable,
  themes as themesTable
} from '../db/schema.js'
import { badRequest, notFound, ok } from '../lib/http.js'
import { writeOperationLog } from '../lib/audit.js'
import { removeUploadIfUnreferenced } from '../lib/uploads.js'
import { getArchiveOrderBy, getInventoryOrderBy } from '../lib/sorting.js'
import { requireAnyPermission, requireAuth, requirePermission } from '../plugins/auth.js'

/** 前端 InventoryForm 对应的请求体校验（Zod）；sku 由后端自动生成 */
const inventoryInputSchema = z.object({
  /** IP 作品名称；不存在时会自动在 ips 表建档 */
  ip: z.string().trim().min(1, '请选择或填写所属 IP').max(60, '所属 IP 最多 60 个字符'),
  /** 商品图片链接（选填）；不填时前端使用品类默认图标 */
  imageUrl: z
    .string()
    .trim()
    .max(500, '图片链接最多 500 个字符')
    .refine(
      (value) => value === '' || /^(https?:\/\/|\/)/i.test(value),
      '图片链接需以 http://、https:// 或 / 开头'
    )
    .optional(),
  /** 角色名称字符串，多个用 / 、 , 分隔；后端拆分写入 characters 关联 */
  role: z.string().trim().max(120, '角色最多 120 个字符').default(''),
  /** 品类名称，必须选择末级品类，如 吧唧 / 亚克力立牌 */
  category: z.string().trim().min(1, '请选择商品品类').max(40, '品类名称过长'),
  /** 款式（选填）：用于区分同系列、同品类、同角色的不同版本 */
  style: z.string().trim().max(40, '款式最多 40 个字符').optional(),
  /** 自定义商品名称（选填）；留空时按「款型 · 品类 · 角色（款式）」自动生成 */
  customName: z.string().trim().max(80, '商品名称最多 80 个字符').optional(),
  /** 可选：款型 id；不传时新建为空，更新时保留原值 */
  seriesId: z.number().int().positive('无效的款型').nullable().optional(),
  /** 可选：主题 id；不传时新建为空，更新时保留原值 */
  themeId: z.number().int().positive('无效的主题').nullable().optional(),
  price: z.number().min(0, '售价不能小于 0').max(9999999, '售价过大'),
  stock: z.number().int('库存数量必须是整数').min(0, '库存数量不能小于 0'),
  status: z.enum(['on_sale', 'off_shelf']),
  note: z.string().trim().max(200, '备注最多 200 个字符').default('')
})

const idParamsSchema = z.object({
  id: z
    .string()
    .regex(/^\d+$/, '无效的商品 ID')
    .transform((value) => Number(value))
    .refine((value) => Number.isSafeInteger(value) && value > 0, '无效的商品 ID')
})

const stockInSchema = z.object({
  quantity: z
    .number()
    .int('入库数量必须是整数')
    .min(1, '入库数量至少为 1')
    .max(99999, '单次入库数量过大')
})

const batchStockInSchema = z.object({
  ids: z
    .array(
      z
        .number()
        .int('无效的商品 ID')
        .positive('无效的商品 ID')
    )
    .min(1, '请选择要入库的商品')
    .max(200, '一次最多入库 200 款商品'),
  quantity: z
    .number()
    .int('入库数量必须是整数')
    .min(1, '入库数量至少为 1')
    .max(99999, '单次入库数量过大')
})

const batchUpdateMerchSchema = z
  .object({
    ids: z
      .array(
        z
          .number()
          .int('无效的商品 ID')
          .positive('无效的商品 ID')
      )
      .min(1, '请选择要修改的周边')
      .max(200, '一次最多修改 200 款周边'),
    category: z.string().trim().min(1, '品类名称不能为空').max(40, '品类名称过长').optional(),
    seriesId: z.number().int().positive('无效的款型').nullable().optional(),
    themeId: z.number().int().positive('无效的主题').nullable().optional()
  })
  .refine(
    (value) =>
      value.category !== undefined || value.seriesId !== undefined || value.themeId !== undefined,
    { message: '请至少选择一项要修改的内容' }
  )

const merchPageQuerySchema = z.object({
  current: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().min(1).max(100).default(10),
  keyword: z.string().trim().optional(),
  ip: z.string().trim().optional(),
  role: z.string().trim().optional(),
  category: z.string().trim().optional(),
  series: z.string().trim().optional(),
  theme: z.string().trim().optional(),
  status: z.enum(['on_sale', 'off_shelf']).optional()
})

const inventoryPageQuerySchema = z.object({
  current: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().min(1).max(100).default(10),
  keyword: z.string().trim().optional(),
  ip: z.string().trim().optional(),
  role: z.string().trim().optional(),
  category: z.string().trim().optional(),
  series: z.string().trim().optional(),
  theme: z.string().trim().optional(),
  level: z.enum(['ok', 'out', 'off']).optional(),
  sortBy: z.enum(['category', 'price', 'stock', 'status']).optional(),
  sortOrder: z.enum(['asc', 'desc']).optional()
})

/** 查询全账号共享的周边档案，并 LEFT JOIN 出全店共享的可出售库存数量 */
function baseQuery() {
  return db
    .select({
      ...getTableColumns(inventoryItems),
      stock: sql<number>`coalesce(${inventorySaleStocks.stock}, 0)`,
      inInventory: sql<number>`coalesce(${inventorySaleStocks.inInventory}, 0)`,
      ip: ips.name,
      category: categories.name,
      series: seriesTable.name,
      theme: themesTable.name
    })
    .from(inventoryItems)
    .innerJoin(ips, eq(inventoryItems.ipId, ips.id))
    .innerJoin(categories, eq(inventoryItems.categoryId, categories.id))
    .leftJoin(seriesTable, eq(inventoryItems.seriesId, seriesTable.id))
    .leftJoin(themesTable, eq(inventoryItems.themeId, themesTable.id))
    .leftJoin(inventorySaleStocks, eq(inventorySaleStocks.inventoryItemId, inventoryItems.id))
}

/**
 * 把角色关联拼成 `role` 文本。
 * 商品名称优先使用自定义名称；未填写时自动生成：
 * 有主题时用「主题 · 品类 · 角色（款式）」，否则用「款型 · 品类 · 角色（款式）」。
 */
function attachRoles<
  T extends {
    id: number
    category: string
    series: string | null
    theme?: string | null
    style?: string | null
    customName?: string | null
  }
>(rows: T[]) {
  const map = new Map<number, string[]>()
  if (rows.length > 0) {
    const ids = rows.map((row) => row.id)
    const links = db
      .select({
        itemId: inventoryItemCharacters.inventoryItemId,
        name: characters.name
      })
      .from(inventoryItemCharacters)
      .innerJoin(characters, eq(inventoryItemCharacters.characterId, characters.id))
      .where(inArray(inventoryItemCharacters.inventoryItemId, ids))
      .orderBy(inventoryItemCharacters.inventoryItemId, inventoryItemCharacters.sortOrder)
      .all()

    for (const link of links) {
      const list = map.get(link.itemId) ?? []
      list.push(link.name)
      map.set(link.itemId, list)
    }
  }
  return rows.map((row) => {
    const role = (map.get(row.id) ?? []).join(' / ')
    const theme = (row.theme ?? '').trim()
    const lead = theme || row.series
    const parts = [lead, row.category, role].filter(Boolean)
    const style = (row.style ?? '').trim()
    const autoName = `${parts.join(' · ')}${style ? `（${style}）` : ''}`
    const customName = (row.customName ?? '').trim()
    return { ...row, role, name: customName || autoName }
  })
}

function findById(id: number) {
  const row = baseQuery().where(eq(inventoryItems.id, id)).get()
  if (!row) return undefined
  return attachRoles([row])[0]
}

/** 解析角色文本为去重后的角色名列表（与保存时保持一致的分隔符规则） */
function normalizeRoleNames(roleText: string) {
  return [
    ...new Set(
      roleText
        .split(/[\/、,，]/)
        .map((name) => name.trim())
        .filter(Boolean)
    )
  ]
}

/** 新增周边时查重：同一 IP + 系列 + 品类 + 角色组合 + 价格视为重复档案 */
function findDuplicateArchive(input: {
  ipId: number
  categoryId: number
  seriesId: number | null
  price: number
  roleText: string
  style: string
}) {
  const wantedRoles = normalizeRoleNames(input.roleText).sort()
  const candidates = db
    .select({ id: inventoryItems.id, style: inventoryItems.style })
    .from(inventoryItems)
    .where(
      and(
        eq(inventoryItems.ipId, input.ipId),
        eq(inventoryItems.categoryId, input.categoryId),
        input.seriesId == null
          ? isNull(inventoryItems.seriesId)
          : eq(inventoryItems.seriesId, input.seriesId),
        eq(inventoryItems.price, input.price)
      )
    )
    .all()
  for (const candidate of candidates) {
    if ((candidate.style ?? '') !== input.style) continue
    const roles = db
      .select({ name: characters.name })
      .from(inventoryItemCharacters)
      .innerJoin(characters, eq(inventoryItemCharacters.characterId, characters.id))
      .where(eq(inventoryItemCharacters.inventoryItemId, candidate.id))
      .all()
      .map((row) => row.name)
      .sort()
    if (
      roles.length === wantedRoles.length &&
      roles.every((name, index) => name === wantedRoles[index])
    ) {
      return findById(candidate.id)
    }
  }
  return undefined
}

/** 周边管理列表：全账号共享的周边档案（stock 为共享可出售库存，仅用于展示） */
function listArchive() {
  // 与周边管理列表保持同一顺序：品类 → 角色版本倒序 → 系列 → 新建 ID 倒序
  return attachRoles(baseQuery().orderBy(...getArchiveOrderBy()).all())
}

type ArchiveFilters = {
  keyword?: string
  ip?: string
  role?: string
  category?: string
  series?: string
  theme?: string
}

/** 把列表筛选条件下推到 SQLite，避免先把全部档案加载到 Node.js */
function buildArchiveConditions(query: ArchiveFilters): SQL[] {
  const conditions: SQL[] = []
  if (query.keyword) {
    const keyword = query.keyword.toLowerCase()
    const displayName = sql`
      case
        when trim(coalesce(${inventoryItems.customName}, '')) <> ''
          then ${inventoryItems.customName}
        else
          coalesce(${seriesTable.name} || ' · ', '') ||
          coalesce(${themesTable.name} || ' · ', '') ||
          ${categories.name} || ' ' ||
          coalesce(${inventoryItems.style}, '')
      end
    `
    conditions.push(sql`(
      instr(lower(${displayName}), ${keyword}) > 0
      or (
        trim(coalesce(${inventoryItems.customName}, '')) = ''
        and exists (
          select 1
          from ${inventoryItemCharacters}
          inner join ${characters}
            on ${characters.id} = ${inventoryItemCharacters.characterId}
          where ${inventoryItemCharacters.inventoryItemId} = ${inventoryItems.id}
            and instr(lower(${characters.name}), ${keyword}) > 0
        )
      )
    )`)
  }
  if (query.ip) conditions.push(eq(ips.name, query.ip))
  if (query.role) {
    conditions.push(sql`exists (
      select 1
      from ${inventoryItemCharacters}
      inner join ${characters}
        on ${characters.id} = ${inventoryItemCharacters.characterId}
      where ${inventoryItemCharacters.inventoryItemId} = ${inventoryItems.id}
        and ${characters.name} = ${query.role}
    )`)
  }
  if (query.category) {
    // 选择一级分组时，把该分组下的所有二级品类一并查出来
    const categoryRow = db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.name, query.category))
      .get()
    const childIds = categoryRow
      ? (db
          .select({ id: categories.id })
          .from(categories)
          .where(eq(categories.parentId, categoryRow.id))
          .all()
          .map((row) => row.id) as number[])
      : []
    if (childIds.length > 0) conditions.push(inArray(categories.id, childIds))
    else if (categoryRow) conditions.push(eq(categories.id, categoryRow.id))
    else conditions.push(eq(categories.name, query.category))
  }
  if (query.series) conditions.push(eq(seriesTable.name, query.series))
  if (query.theme) conditions.push(eq(themesTable.name, query.theme))
  return conditions
}

/** 资料管理相关的公共字典一次返回，避免每个页面分别请求 4 个接口 */
function getReferenceData() {
  const categoryCountRows = db
    .select({ categoryId: inventoryItems.categoryId, itemCount: sql<number>`count(*)` })
    .from(inventoryItems)
    .groupBy(inventoryItems.categoryId)
    .all()
  const seriesCountRows = db
    .select({ seriesId: inventoryItems.seriesId, itemCount: sql<number>`count(*)` })
    .from(inventoryItems)
    .groupBy(inventoryItems.seriesId)
    .all()
  const themeCountRows = db
    .select({ themeId: inventoryItems.themeId, itemCount: sql<number>`count(*)` })
    .from(inventoryItems)
    .groupBy(inventoryItems.themeId)
    .all()
  const categoryCountMap = new Map(
    categoryCountRows.map((row) => [row.categoryId, Number(row.itemCount)])
  )
  const seriesCountMap = new Map(
    seriesCountRows
      .filter((row) => row.seriesId != null)
      .map((row) => [row.seriesId as number, Number(row.itemCount)])
  )
  const themeCountMap = new Map(
    themeCountRows
      .filter((row) => row.themeId != null)
      .map((row) => [row.themeId as number, Number(row.itemCount)])
  )

  return {
    ips: db.select({ id: ips.id, name: ips.name }).from(ips).orderBy(ips.id).all(),
    series: db
      .select()
      .from(seriesTable)
      .orderBy(seriesTable.sortOrder, seriesTable.id)
      .all()
      .map((row) => ({ ...row, itemCount: seriesCountMap.get(row.id) ?? 0 })),
    themes: db
      .select()
      .from(themesTable)
      .orderBy(themesTable.sortOrder, themesTable.id)
      .all()
      .map((row) => ({ ...row, itemCount: themeCountMap.get(row.id) ?? 0 })),
    categories: db
      .select({
        id: categories.id,
        parentId: categories.parentId,
        name: categories.name,
        code: categories.code,
        sortOrder: categories.sortOrder,
        isActive: categories.isActive
      })
      .from(categories)
      .orderBy(categories.sortOrder, categories.id)
      .all()
      .map((row) => ({ ...row, itemCount: categoryCountMap.get(row.id) ?? 0 })),
    characters: db
      .select({
        id: characters.id,
        ipId: characters.ipId,
        name: characters.name,
        version: characters.version,
        sortOrder: characters.sortOrder
      })
      .from(characters)
      .orderBy(characters.ipId, characters.sortOrder, characters.id)
      .all()
  }
}

/**
 * 写入某个账号自己的库存数量；档案本身是全账号共享的。
 * 只有库存 > 0 或已经在当前账号库存列表里的商品才保留库存记录，
 * 尚未入库的公共周边档案即使编辑时库存填 0，也不会自动加入当前账号库存。
 */
/** 更新全店共享的可出售库存；库存为 0 时保留已加入列表的标记，用于售罄统计 */
function setSaleStock(itemId: number, stock: number, updatedAt: string) {
  const existing = db
    .select({
      inventoryItemId: inventorySaleStocks.inventoryItemId,
      inInventory: inventorySaleStocks.inInventory
    })
    .from(inventorySaleStocks)
    .where(eq(inventorySaleStocks.inventoryItemId, itemId))
    .get()
  if (existing) {
    db.update(inventorySaleStocks)
      .set({
        stock,
        inInventory: existing.inInventory === 1 || stock > 0 ? 1 : 0,
        updatedAt
      })
      .where(eq(inventorySaleStocks.inventoryItemId, itemId))
      .run()
  } else if (stock > 0) {
    db.insert(inventorySaleStocks)
      .values({ inventoryItemId: itemId, stock, inInventory: 1, updatedAt })
      .run()
  }
}

function findCategoryByName(name: string) {
  const rows = db
    .select({ id: categories.id, code: categories.code })
    .from(categories)
    .where(eq(categories.name, name))
    .all()
  if (rows.length === 0) throw badRequest(`未找到品类「${name}」，请先在 categories 表维护品类`)
  const row = rows[0]
  const child = db
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.parentId, row.id))
    .get()
  if (child) throw badRequest(`「${name}」是父类品类，请选择具体的子类`)
  return row
}

function ensureSeriesExists(seriesId: number, ipId: number) {
  const row = db.select().from(seriesTable).where(eq(seriesTable.id, seriesId)).get()
  if (!row) throw badRequest(`款型 ${seriesId} 不存在`)
  if (row.ipId !== ipId) throw badRequest('所选款型不属于当前 IP')
  return row.id
}

function ensureThemeExists(themeId: number, ipId: number) {
  const row = db.select().from(themesTable).where(eq(themesTable.id, themeId)).get()
  if (!row) throw badRequest(`主题 ${themeId} 不存在`)
  if (row.ipId !== ipId) throw badRequest('所选主题不属于当前 IP')
  return row.id
}

/** 自动生成唯一的 SKU（MW- 开头 + 10 位随机十六进制） */
function generateUniqueSku(): string {
  for (let attempt = 0; attempt < 20; attempt++) {
    const sku = `MW-${randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`
    const exists = db
      .select({ id: inventoryItems.id })
      .from(inventoryItems)
      .where(eq(inventoryItems.sku, sku))
      .get()
    if (!exists) return sku
  }
  throw new Error('无法生成唯一 SKU，请重试')
}

export async function inventoryRoutes(app: FastifyInstance) {
  /** IP 字典列表：供筛选与新增商品下拉使用 */
  app.get('/api/ips', { preHandler: requireAuth }, async (_request, reply) => {
    const rows = db.select({ id: ips.id, name: ips.name }).from(ips).orderBy(ips.id).all()
    return ok(reply, rows)
  })

  /** 品类列表（平铺返回） */
  app.get('/api/categories', { preHandler: requireAuth }, async (_request, reply) => {
    const rows = db
      .select({
        id: categories.id,
        parentId: categories.parentId,
        name: categories.name,
        code: categories.code,
        sortOrder: categories.sortOrder,
        isActive: categories.isActive
      })
      .from(categories)
      .orderBy(categories.sortOrder, categories.id)
      .all()
    return ok(reply, rows)
  })

  /** 系列列表：跨主题的款型 / 画风系列 */
  app.get('/api/series', { preHandler: requireAuth }, async (_request, reply) => {
    const rows = db
      .select()
      .from(seriesTable)
      .orderBy(seriesTable.sortOrder, seriesTable.id)
      .all()
    return ok(reply, rows)
  })

  /** 主题列表 */
  app.get('/api/themes', { preHandler: requireAuth }, async (_request, reply) => {
    const rows = db
      .select()
      .from(themesTable)
      .orderBy(themesTable.sortOrder, themesTable.id)
      .all()
    return ok(reply, rows)
  })

  /** 角色字典 */
  app.get('/api/characters', { preHandler: requireAuth }, async (_request, reply) => {
    const rows = db
      .select({
        id: characters.id,
        ipId: characters.ipId,
        name: characters.name,
        version: characters.version,
        sortOrder: characters.sortOrder
      })
      .from(characters)
      .orderBy(characters.ipId, characters.sortOrder, characters.id)
      .all()
    return ok(reply, rows)
  })

  app.get('/api/reference-data', { preHandler: requireAuth }, async (_request, reply) => {
    return ok(reply, getReferenceData())
  })

  /** 全店共享的可出售库存列表：筛选、分页和汇总均由 SQLite 执行 */
  app.get('/api/inventory', { preHandler: requireAuth }, async (request, reply) => {
    const query = inventoryPageQuerySchema.parse(request.query)
    const summaryRow = db
      .select({
        totalSku: sql<number>`coalesce(sum(case when coalesce(${inventorySaleStocks.inInventory}, 0) = 1 and ${inventorySaleStocks.stock} > 0 then 1 else 0 end), 0)`,
        onSaleCount: sql<number>`coalesce(sum(case when coalesce(${inventorySaleStocks.inInventory}, 0) = 1 and ${inventorySaleStocks.stock} > 0 and ${inventoryItems.status} = 'on_sale' then 1 else 0 end), 0)`,
        offShelfCount: sql<number>`coalesce(sum(case when coalesce(${inventorySaleStocks.inInventory}, 0) = 1 and ${inventorySaleStocks.stock} > 0 and ${inventoryItems.status} != 'on_sale' then 1 else 0 end), 0)`,
        totalStock: sql<number>`coalesce(sum(case when coalesce(${inventorySaleStocks.inInventory}, 0) = 1 and ${inventorySaleStocks.stock} > 0 then ${inventorySaleStocks.stock} else 0 end), 0)`,
        totalValue: sql<number>`coalesce(sum(case when coalesce(${inventorySaleStocks.inInventory}, 0) = 1 and ${inventorySaleStocks.stock} > 0 then ${inventoryItems.price} * ${inventorySaleStocks.stock} else 0 end), 0)`,
        outCount: sql<number>`coalesce(sum(case when coalesce(${inventorySaleStocks.inInventory}, 0) = 1 and ${inventorySaleStocks.stock} <= 0 and ${inventoryItems.status} = 'on_sale' then 1 else 0 end), 0)`
      })
      .from(inventoryItems)
      .leftJoin(inventorySaleStocks, eq(inventorySaleStocks.inventoryItemId, inventoryItems.id))
      .get()!
    const summary = {
      totalSku: Number(summaryRow.totalSku),
      onSaleCount: Number(summaryRow.onSaleCount),
      offShelfCount: Number(summaryRow.offShelfCount),
      totalStock: Number(summaryRow.totalStock),
      totalValue: Number(summaryRow.totalValue),
      outCount: Number(summaryRow.outCount)
    }
    const conditions = buildArchiveConditions(query)
    if (query.level === 'out') {
      conditions.push(
        eq(inventoryItems.status, 'on_sale'),
        eq(inventorySaleStocks.inInventory, 1),
        sql`${inventorySaleStocks.stock} <= 0`
      )
    } else {
      conditions.push(
        eq(inventorySaleStocks.inInventory, 1),
        sql`${inventorySaleStocks.stock} > 0`
      )
      if (query.level === 'ok') conditions.push(eq(inventoryItems.status, 'on_sale'))
      if (query.level === 'off') conditions.push(eq(inventoryItems.status, 'off_shelf'))
    }
    const where = and(...conditions)
    const start = (query.current - 1) * query.size
    const count = db
      .select({ total: sql<number>`count(*)` })
      .from(inventoryItems)
      .innerJoin(ips, eq(inventoryItems.ipId, ips.id))
      .innerJoin(categories, eq(inventoryItems.categoryId, categories.id))
      .leftJoin(seriesTable, eq(inventoryItems.seriesId, seriesTable.id))
      .leftJoin(themesTable, eq(inventoryItems.themeId, themesTable.id))
      .leftJoin(inventorySaleStocks, eq(inventorySaleStocks.inventoryItemId, inventoryItems.id))
      .where(where)
      .get()
    const items = attachRoles(
      baseQuery()
        .where(where)
        .orderBy(...getInventoryOrderBy(query))
        .limit(query.size)
        .offset(start)
        .all()
    )
    return ok(reply, {
      items,
      total: Number(count?.total ?? 0),
      current: query.current,
      size: query.size,
      summary
    })
  })

  /** 周边管理分页列表：支持关键词 / IP / 品类 / 系列 / 销售状态筛选 */
  app.get('/api/merch', { preHandler: requireAuth }, async (request, reply) => {
    const query = merchPageQuerySchema.parse(request.query)
    const conditions = buildArchiveConditions(query)
    if (query.status) conditions.push(eq(inventoryItems.status, query.status))
    const where = and(...conditions)
    const start = (query.current - 1) * query.size
    const count = db
      .select({ total: sql<number>`count(*)` })
      .from(inventoryItems)
      .innerJoin(ips, eq(inventoryItems.ipId, ips.id))
      .innerJoin(categories, eq(inventoryItems.categoryId, categories.id))
      .leftJoin(seriesTable, eq(inventoryItems.seriesId, seriesTable.id))
      .leftJoin(themesTable, eq(inventoryItems.themeId, themesTable.id))
      .where(where)
      .get()
    const items = attachRoles(
      baseQuery()
        .where(where)
        .orderBy(...getArchiveOrderBy())
        .limit(query.size)
        .offset(start)
        .all()
    )
    return ok(reply, {
      items,
      total: Number(count?.total ?? 0),
      current: query.current,
      size: query.size
    })
  })

  /** 库存货值统计：按当前可出售库存汇总到 IP / 品类 / 系列 / 角色 */
  app.get('/api/inventory/value-stats', { preHandler: requireAuth }, async (_request, reply) => {
    const rows = attachRoles(
      baseQuery()
        .where(
          and(
            eq(inventorySaleStocks.inInventory, 1),
            sql`${inventorySaleStocks.stock} > 0`
          )
        )
        .all()
    )
    type StatMap = Map<string, { name: string; value: number; quantity: number; skuCount: number }>
    const ipMap: StatMap = new Map()
    const categoryMap: StatMap = new Map()
    const seriesMap: StatMap = new Map()
    const roleMap: StatMap = new Map()
    const add = (map: StatMap, name: string, value: number, quantity: number) => {
      const item = map.get(name) ?? { name, value: 0, quantity: 0, skuCount: 0 }
      item.value += value
      item.quantity += quantity
      item.skuCount += 1
      map.set(name, item)
    }
    for (const row of rows) {
      const quantity = Number(row.stock || 0)
      const value = Number(row.price || 0) * quantity
      add(ipMap, row.ip || '未分类 IP', value, quantity)
      add(categoryMap, row.category || '未分类品类', value, quantity)
      add(seriesMap, row.series || '未分类系列', value, quantity)
      add(roleMap, row.role || '未标注角色', value, quantity)
    }
    const sortList = (map: StatMap) =>
      [...map.values()]
        .map((row) => ({ ...row, value: Math.round(row.value * 100) / 100 }))
        .sort((a, b) => b.value - a.value || b.quantity - a.quantity || a.name.localeCompare(b.name))
    const byIp = sortList(ipMap)
    const byCategory = sortList(categoryMap)
    const bySeries = sortList(seriesMap)
    const byRole = sortList(roleMap)
    const totalValue = byIp.reduce((sum, row) => sum + row.value, 0)
    return ok(reply, {
      totalValue: Math.round(totalValue * 100) / 100,
      byIp,
      byCategory,
      bySeries,
      byRole
    })
  })

  /** 全量周边档案：快速入库 / 售罄统计 / 收藏选择使用 */
  app.get('/api/merch/all', { preHandler: requireAuth }, async (_request, reply) => {
    return ok(reply, listArchive())
  })

  app.get('/api/inventory/:id', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params)
    const row = findById(id)
    if (!row) throw notFound('商品不存在或已被删除')
    return ok(reply, row)
  })

  app.post('/api/inventory', { preHandler: requirePermission('merch:add') }, async (request, reply) => {
    const input = inventoryInputSchema.parse(request.body)

    const {
      ip: ipName,
      role: roleText,
      category: categoryName,
      seriesId: inputSeriesId,
      themeId: inputThemeId,
      imageUrl,
      stock,
      style: inputStyle,
      customName: inputCustomName,
      ...fields
    } = input
    const style = inputStyle ?? ''
    const customName = inputCustomName ?? ''
    const ipId = getOrCreateIpId(ipName)
    const category = findCategoryByName(categoryName)
    const categoryId = category.id
    const seriesId =
      inputSeriesId == null ? null : ensureSeriesExists(inputSeriesId, ipId)
    const themeId = inputThemeId == null ? null : ensureThemeExists(inputThemeId, ipId)
    const duplicate = findDuplicateArchive({
      ipId,
      categoryId,
      seriesId,
      price: fields.price,
      roleText,
      style
    })
    if (duplicate) {
      throw badRequest(
        `已存在相同的周边档案「${duplicate.name}」（${duplicate.sku}），请勿重复新增`
      )
    }
    const now = new Date().toISOString()

    const inserted = db
      .insert(inventoryItems)
      .values({
        ...fields,
        style,
        customName,
        imageUrl: imageUrl ?? '',
        sku: generateUniqueSku(),
        ipId,
        categoryId,
        seriesId,
        themeId,
        createdAt: now,
        updatedAt: now
      })
      .returning({ id: inventoryItems.id })
      .get()
    setSaleStock(inserted.id, stock, now)
    syncItemCharacters(inserted.id, ipId, roleText)
    const created = findById(inserted.id)
    writeOperationLog(request, {
      module: 'inventory',
      action: 'create',
      targetType: 'inventory_item',
      targetId: inserted.id,
      targetName: created?.name ?? '',
      summary: `新增商品「${created?.name ?? ''}」，初始库存 ${stock} 件`,
      detail: {
        stock,
        price: fields.price,
        status: fields.status,
        ip: ipName,
        category: categoryName,
        role: roleText,
        style,
        customName,
        seriesId,
        themeId,
        note: fields.note
      }
    })
    return ok(reply, created, '商品已新增')
  })

  app.put(
    '/api/inventory/:id',
    { preHandler: requireAnyPermission(['inventory:edit', 'merch:edit']) },
    async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params)
    const input = inventoryInputSchema.parse(request.body)
    const existing = findById(id)
    if (!existing) throw notFound('商品不存在或已被删除')

    const {
      ip: ipName,
      role: roleText,
      category: categoryName,
      seriesId: inputSeriesId,
      themeId: inputThemeId,
      imageUrl,
      stock,
      style: inputStyle,
      customName: inputCustomName,
      ...fields
    } = input
    const nextStyle = inputStyle === undefined ? (existing.style ?? '') : inputStyle
    const nextCustomName =
      inputCustomName === undefined ? (existing.customName ?? '') : inputCustomName
    const ipId = getOrCreateIpId(ipName)
    const category = findCategoryByName(categoryName)
    const categoryId = category.id
    // 前端目前没传 seriesId / themeId 时：IP 没变就保留原值，IP 变了就清空，避免跨 IP 错挂
    const seriesId =
      inputSeriesId === undefined
        ? existing.ipId === ipId
          ? existing.seriesId
          : null
        : inputSeriesId === null
          ? null
          : ensureSeriesExists(inputSeriesId, ipId)
    const themeId =
      inputThemeId === undefined
        ? existing.ipId === ipId
          ? (existing.themeId ?? null)
          : null
        : inputThemeId === null
          ? null
          : ensureThemeExists(inputThemeId, ipId)

    const now = new Date().toISOString()
    const nextImageUrl = imageUrl === undefined ? existing.imageUrl : imageUrl
    db.update(inventoryItems)
      .set({
        ...fields,
        style: nextStyle,
        customName: nextCustomName,
        imageUrl: nextImageUrl,
        ipId,
        categoryId,
        seriesId,
        themeId,
        updatedAt: now
      })
      .where(eq(inventoryItems.id, id))
      .run()
    setSaleStock(id, stock, now)
    syncItemCharacters(id, ipId, roleText)
    if (existing.imageUrl !== nextImageUrl) removeUploadIfUnreferenced(existing.imageUrl)

    const updated = findById(id)
    const changes: string[] = []
    if (existing.stock !== stock) changes.push(`库存 ${existing.stock} → ${stock}`)
    if (existing.price !== fields.price) changes.push(`售价 ¥${existing.price} → ¥${fields.price}`)
    if (existing.status !== fields.status) {
      const label = (value: string) => (value === 'on_sale' ? '在售' : '下架')
      changes.push(`状态 ${label(existing.status)} → ${label(fields.status)}`)
    }
    if (existing.ip !== ipName) changes.push(`IP ${existing.ip} → ${ipName}`)
    if (existing.category !== categoryName) changes.push(`品类 ${existing.category} → ${categoryName}`)
    if ((existing.role || '') !== (roleText || '')) {
      changes.push(`角色 ${existing.role || '无'} → ${roleText || '无'}`)
    }
    if (existing.seriesId !== seriesId) changes.push('款型已调整')
    if ((existing.themeId ?? null) !== themeId) changes.push('主题已调整')
    if ((existing.style ?? '') !== nextStyle) {
      changes.push(`款式 ${existing.style || '无'} → ${nextStyle || '无'}`)
    }
    if ((existing.customName ?? '') !== nextCustomName) {
      changes.push(nextCustomName ? `商品名称改为「${nextCustomName}」` : '商品名称恢复自动生成')
    }
    if (existing.note !== fields.note) changes.push('备注已修改')
    if (existing.imageUrl !== nextImageUrl) changes.push('商品图片已更换')
    writeOperationLog(request, {
      module: 'inventory',
      action: 'update',
      targetType: 'inventory_item',
      targetId: id,
      targetName: updated?.name ?? existing.name,
      summary: `编辑商品「${updated?.name ?? existing.name}」${changes.length > 0 ? `：${changes.join('，')}` : ''}`,
      detail: {
        before: {
          name: existing.name,
          stock: existing.stock,
          price: existing.price,
          status: existing.status,
          ip: existing.ip,
          category: existing.category,
          role: existing.role,
          style: existing.style ?? '',
          customName: existing.customName ?? '',
          seriesId: existing.seriesId,
          themeId: existing.themeId ?? null,
          note: existing.note
        },
        after: {
          name: updated?.name ?? existing.name,
          stock,
          price: fields.price,
          status: fields.status,
          ip: ipName,
          category: categoryName,
          role: roleText,
          style: nextStyle,
          customName: nextCustomName,
          seriesId,
          themeId,
          note: fields.note
        }
      }
    })

    return ok(reply, updated, '库存信息已保存')
  })

  /** 快捷入库：只接收数量，直接累加到现有库存 */
  app.post('/api/inventory/:id/stock-in', { preHandler: requirePermission('inventory:edit') }, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params)
    const { quantity } = stockInSchema.parse(request.body)
    const existing = findById(id)
    if (!existing) throw notFound('商品不存在或已被删除')

    setSaleStock(id, existing.stock + quantity, new Date().toISOString())

    const afterStock = existing.stock + quantity
    writeOperationLog(request, {
      module: 'inventory',
      action: 'stock_in',
      targetType: 'inventory_item',
      targetId: id,
      targetName: existing.name,
      summary: `商品「${existing.name}」入库 ${quantity} 件（库存 ${existing.stock} → ${afterStock}）`,
      detail: {
        quantity,
        beforeStock: existing.stock,
        afterStock
      }
    })

    return ok(reply, findById(id), `已入库 ${quantity} 件`)
  })

  /** 批量一键入库：多选商品，统一累加相同数量；全部校验通过后再写入 */
  app.post(
    '/api/inventory/batch-stock-in',
    { preHandler: requirePermission('inventory:edit') },
    async (request, reply) => {
      const input = batchStockInSchema.parse(request.body)
      const ids = [...new Set(input.ids)]
      const items = ids.map((id) => findById(id))
      if (items.some((item) => !item)) {
        throw notFound('部分商品不存在或已被删除，请刷新后重试')
      }

      const now = new Date().toISOString()
      const updated = sqlite.transaction(() => {
        const list = []
        for (const item of items) {
          const existing = item!
          const beforeStock = existing.stock
          const afterStock = beforeStock + input.quantity
          setSaleStock(existing.id, afterStock, now)
          writeOperationLog(request, {
            module: 'inventory',
            action: 'stock_in',
            targetType: 'inventory_item',
            targetId: existing.id,
            targetName: existing.name,
            summary: `商品「${existing.name}」入库 ${input.quantity} 件（库存 ${beforeStock} → ${afterStock}）`,
            detail: {
              quantity: input.quantity,
              beforeStock,
              afterStock,
              batch: true
            }
          })
          list.push(findById(existing.id))
        }
        return list
      })()

      return ok(
        reply,
        updated,
        `已为 ${ids.length} 款商品各入库 ${input.quantity} 件`
      )
    }
  )

  /** 批量修改周边档案的品类 / 款型 / 主题；未传的字段保持不变，款型 / 主题传 null 表示清空 */
  app.post(
    '/api/merch/batch-update',
    { preHandler: requirePermission('merch:edit') },
    async (request, reply) => {
      const input = batchUpdateMerchSchema.parse(request.body)
      const ids = [...new Set(input.ids)]
      const items = ids.map((id) => findById(id))
      if (items.some((item) => !item)) {
        throw notFound('部分商品不存在或已被删除，请刷新后重试')
      }

      const categoryId = input.category === undefined ? undefined : findCategoryByName(input.category).id
      for (const item of items) {
        if (input.seriesId != null || input.themeId != null) {
          const ipId = item!.ipId
          if (input.seriesId != null) ensureSeriesExists(input.seriesId, ipId)
          if (input.themeId != null) ensureThemeExists(input.themeId, ipId)
        }
      }

      const seriesName =
        input.seriesId == null
          ? null
          : (db
              .select({ name: seriesTable.name })
              .from(seriesTable)
              .where(eq(seriesTable.id, input.seriesId))
              .get()?.name ?? null)
      const themeName =
        input.themeId == null
          ? null
          : (db
              .select({ name: themesTable.name })
              .from(themesTable)
              .where(eq(themesTable.id, input.themeId))
              .get()?.name ?? null)

      const now = new Date().toISOString()
      const updated = sqlite.transaction(() => {
        const list = []
        for (const item of items) {
          const existing = item!
          const patch: {
            updatedAt: string
            categoryId?: number
            seriesId?: number | null
            themeId?: number | null
          } = { updatedAt: now }
          const changes: string[] = []

          if (categoryId !== undefined && existing.categoryId !== categoryId) {
            patch.categoryId = categoryId
            changes.push(`品类 ${existing.category} → ${input.category}`)
          }
          if (input.seriesId !== undefined) {
            const nextSeriesId = input.seriesId ?? null
            if ((existing.seriesId ?? null) !== nextSeriesId) {
              patch.seriesId = nextSeriesId
              changes.push(`款型 ${existing.series || '无'} → ${seriesName || '无'}`)
            }
          }
          if (input.themeId !== undefined) {
            const nextThemeId = input.themeId ?? null
            if ((existing.themeId ?? null) !== nextThemeId) {
              patch.themeId = nextThemeId
              changes.push(`主题 ${existing.theme || '无'} → ${themeName || '无'}`)
            }
          }
          if (changes.length === 0) continue

          db.update(inventoryItems)
            .set(patch)
            .where(eq(inventoryItems.id, existing.id))
            .run()
          const after = findById(existing.id)
          writeOperationLog(request, {
            module: 'inventory',
            action: 'update',
            targetType: 'inventory_item',
            targetId: existing.id,
            targetName: after?.name ?? existing.name,
            summary: `批量修改周边「${after?.name ?? existing.name}」：${changes.join('，')}`,
            detail: {
              before: {
                name: existing.name,
                category: existing.category,
                seriesId: existing.seriesId,
                themeId: existing.themeId ?? null
              },
              after: {
                name: after?.name ?? existing.name,
                category: after?.category ?? existing.category,
                seriesId: after?.seriesId ?? null,
                themeId: after?.themeId ?? null
              },
              changes,
              batch: true
            }
          })
          list.push(after)
        }
        return list
      })()

      const message =
        updated.length > 0
          ? `已批量修改 ${updated.length} 款周边`
          : '所选周边无需修改'
      return ok(reply, updated, message)
    }
  )

  app.delete('/api/inventory/:id', { preHandler: requirePermission('inventory:remove') }, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params)
    const existing = findById(id)
    if (!existing) throw notFound('商品不存在或已被删除')
    // 库存列表里的删除把商品移出全店可出售库存；共享的周边档案和个人收藏不受影响
    db.delete(inventorySaleStocks).where(eq(inventorySaleStocks.inventoryItemId, id)).run()
    writeOperationLog(request, {
      module: 'inventory',
      action: 'remove',
      targetType: 'inventory_item',
      targetId: id,
      targetName: existing.name,
      summary: `将商品「${existing.name}」移出可出售库存（原库存 ${existing.stock} 件）`,
      detail: { stock: existing.stock }
    })
    return ok(reply, null, '已从可出售库存移除')
  })

  /** 只有周边管理里的删除才会删掉全账号共享的档案（连同可出售库存、个人收藏与销售记录） */
  app.delete('/api/merch/:id', { preHandler: requirePermission('merch:delete') }, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params)
    const existing = findById(id)
    if (!existing) throw notFound('周边档案不存在或已被删除')
    db.delete(inventorySaleStocks).where(eq(inventorySaleStocks.inventoryItemId, id)).run()
    db.delete(personalCollectionStocks).where(eq(personalCollectionStocks.inventoryItemId, id)).run()
    db.delete(inventoryItems).where(eq(inventoryItems.id, id)).run()
    removeUploadIfUnreferenced(existing.imageUrl)
    writeOperationLog(request, {
      module: 'merch',
      action: 'delete',
      targetType: 'inventory_item',
      targetId: id,
      targetName: existing.name,
      summary: `删除周边档案「${existing.name}」`,
      detail: {
        sku: existing.sku,
        ip: existing.ip,
        category: existing.category,
        role: existing.role
      }
    })
    return ok(reply, null, '周边档案已删除')
  })

}
