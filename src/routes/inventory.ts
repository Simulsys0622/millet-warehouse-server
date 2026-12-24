import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { and, eq, getTableColumns, inArray, ne, sql } from 'drizzle-orm'
import {
  db,
  getOrCreateIpId,
  resetInventoryToSeed,
  syncItemCharacters
} from '../db/index.js'
import {
  categories,
  characters,
  inventoryItemCharacters,
  inventoryItems,
  ips,
  series as seriesTable
} from '../db/schema.js'
import { env } from '../env.js'
import { AppError, badRequest, conflict, notFound, ok } from '../lib/http.js'
import { requireAuth } from '../plugins/auth.js'

/** 前端 InventoryForm 对应的请求体校验（Zod）；category 传品类名称，兼容一级/二级品类 */
const inventoryInputSchema = z.object({
  sku: z
    .string()
    .trim()
    .min(3, 'SKU 至少 3 位')
    .max(24, 'SKU 最多 24 位')
    .regex(/^[A-Za-z0-9-]+$/, 'SKU 仅支持字母、数字和短横线')
    .transform((value) => value.toUpperCase()),
  name: z.string().trim().min(1, '请输入商品名称').max(40, '商品名称最多 40 个字符'),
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
  /** 品类名称，如 吧唧 / 入队吧唧 / 亚克力立牌 */
  category: z.string().trim().min(1, '请选择商品品类').max(40, '品类名称过长'),
  /** 可选：系列 id；不传时新建为空，更新时保留原值 */
  seriesId: z.number().int().positive('无效的系列').nullable().optional(),
  price: z.number().min(0, '售价不能小于 0').max(9999999, '售价过大'),
  stock: z.number().int('库存数量必须是整数').min(0, '库存数量不能小于 0'),
  location: z.string().trim().min(1, '请选择存放库位').max(20, '库位编码最多 20 个字符'),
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

/** 查询库存商品，附带 ip / category / series 名称 */
function baseQuery() {
  return db
    .select({
      ...getTableColumns(inventoryItems),
      ip: ips.name,
      category: categories.name,
      series: seriesTable.name
    })
    .from(inventoryItems)
    .innerJoin(ips, eq(inventoryItems.ipId, ips.id))
    .innerJoin(categories, eq(inventoryItems.categoryId, categories.id))
    .leftJoin(seriesTable, eq(inventoryItems.seriesId, seriesTable.id))
}

/** 把角色关联拼成 `role` 文本，保持 InventoryItem.role 字段兼容 */
function attachRoles<T extends { id: number }>(rows: T[]) {
  if (rows.length === 0) return rows.map((row) => ({ ...row, role: '' }))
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

  const map = new Map<number, string[]>()
  for (const link of links) {
    const list = map.get(link.itemId) ?? []
    list.push(link.name)
    map.set(link.itemId, list)
  }
  return rows.map((row) => ({ ...row, role: (map.get(row.id) ?? []).join(' / ') }))
}

function findById(id: number) {
  const row = baseQuery().where(eq(inventoryItems.id, id)).get()
  if (!row) return undefined
  return attachRoles([row])[0]
}

function listAll() {
  return attachRoles(baseQuery().orderBy(inventoryItems.id).all())
}

function findCategoryIdByName(name: string): number {
  const rows = db
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.name, name))
    .all()
  if (rows.length === 0) throw badRequest(`未找到品类「${name}」，请先在 categories 表维护品类`)
  return rows[0].id
}

function ensureSeriesExists(seriesId: number, ipId: number) {
  const row = db.select().from(seriesTable).where(eq(seriesTable.id, seriesId)).get()
  if (!row) throw badRequest(`系列 ${seriesId} 不存在`)
  if (row.ipId !== ipId) throw badRequest('所选系列不属于当前 IP')
  return row.id
}

function ensureSkuAvailable(sku: string, excludeId?: number) {
  const condition = excludeId
    ? and(eq(inventoryItems.sku, sku), ne(inventoryItems.id, excludeId))
    : eq(inventoryItems.sku, sku)
  const existing = db.select({ id: inventoryItems.id }).from(inventoryItems).where(condition).get()
  if (existing) throw conflict(`SKU「${sku}」已存在，请更换一个编码`)
}

export async function inventoryRoutes(app: FastifyInstance) {
  /** IP 字典列表：供筛选与新增商品下拉使用 */
  app.get('/api/ips', { preHandler: requireAuth }, async (_request, reply) => {
    const rows = db.select({ id: ips.id, name: ips.name }).from(ips).orderBy(ips.id).all()
    return ok(reply, rows)
  })

  /** 品类树（平铺返回，前端可按 parentId 组树）；一级品类和二级品类都在内 */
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

  /** 系列列表：含普通系列与联动系列 */
  app.get('/api/series', { preHandler: requireAuth }, async (_request, reply) => {
    const rows = db
      .select()
      .from(seriesTable)
      .orderBy(seriesTable.sortOrder, seriesTable.id)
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

  /** 库存列表（需求还小，一次返回全部；搜索筛选分页前端本地完成） */
  app.get('/api/inventory', { preHandler: requireAuth }, async (_request, reply) => {
    return ok(reply, listAll())
  })

  app.get('/api/inventory/:id', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params)
    const row = findById(id)
    if (!row) throw notFound('商品不存在或已被删除')
    return ok(reply, row)
  })

  app.post('/api/inventory', { preHandler: requireAuth }, async (request, reply) => {
    const input = inventoryInputSchema.parse(request.body)
    ensureSkuAvailable(input.sku)

    const {
      ip: ipName,
      role: roleText,
      category: categoryName,
      seriesId: inputSeriesId,
      imageUrl,
      ...fields
    } = input
    const ipId = getOrCreateIpId(ipName)
    const categoryId = findCategoryIdByName(categoryName)
    const seriesId =
      inputSeriesId == null ? null : ensureSeriesExists(inputSeriesId, ipId)
    const now = new Date().toISOString()

    const inserted = db
      .insert(inventoryItems)
      .values({
        ...fields,
        imageUrl: imageUrl ?? '',
        ipId,
        categoryId,
        seriesId,
        createdAt: now,
        updatedAt: now
      })
      .returning({ id: inventoryItems.id })
      .get()
    syncItemCharacters(inserted.id, ipId, roleText)
    return ok(reply, findById(inserted.id), '商品已新增')
  })

  app.put('/api/inventory/:id', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params)
    const input = inventoryInputSchema.parse(request.body)
    const existing = findById(id)
    if (!existing) throw notFound('商品不存在或已被删除')
    ensureSkuAvailable(input.sku, id)

    const {
      ip: ipName,
      role: roleText,
      category: categoryName,
      seriesId: inputSeriesId,
      imageUrl,
      ...fields
    } = input
    const ipId = getOrCreateIpId(ipName)
    const categoryId = findCategoryIdByName(categoryName)
    // 前端目前没传 seriesId 时：IP 没变就保留原系列，IP 变了就清空，避免跨 IP 错挂
    const seriesId =
      inputSeriesId === undefined
        ? existing.ipId === ipId
          ? existing.seriesId
          : null
        : inputSeriesId === null
          ? null
          : ensureSeriesExists(inputSeriesId, ipId)

    db.update(inventoryItems)
      .set({
        ...fields,
        imageUrl: imageUrl === undefined ? existing.imageUrl : imageUrl,
        ipId,
        categoryId,
        seriesId,
        updatedAt: new Date().toISOString()
      })
      .where(eq(inventoryItems.id, id))
      .run()
    syncItemCharacters(id, ipId, roleText)

    return ok(reply, findById(id), '库存信息已保存')
  })

  /** 快捷入库：只接收数量，直接累加到现有库存 */
  app.post('/api/inventory/:id/stock-in', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params)
    const { quantity } = stockInSchema.parse(request.body)
    const existing = findById(id)
    if (!existing) throw notFound('商品不存在或已被删除')

    db.update(inventoryItems)
      .set({
        stock: sql`${inventoryItems.stock} + ${quantity}`,
        updatedAt: new Date().toISOString()
      })
      .where(eq(inventoryItems.id, id))
      .run()

    return ok(reply, findById(id), `已入库 ${quantity} 件`)
  })

  app.delete('/api/inventory/:id', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params)
    const existing = findById(id)
    if (!existing) throw notFound('商品不存在或已被删除')
    db.delete(inventoryItems).where(eq(inventoryItems.id, id)).run()
    return ok(reply, null, '商品已删除')
  })

  /** 重置示例数据：会覆盖所有库存及字典，生产环境可通过 ALLOW_RESET_DEMO=false 关闭 */
  app.post('/api/inventory/reset-demo', { preHandler: requireAuth }, async (request, reply) => {
    if (!env.allowResetDemo) throw new AppError('当前环境已关闭「重置示例数据」功能', 403)
    if (!['R_SUPER', 'R_ADMIN'].includes(request.user.role)) {
      throw new AppError('没有权限重置示例数据', 403)
    }
    resetInventoryToSeed()
    return ok(reply, listAll(), '示例数据已重置')
  })
}
