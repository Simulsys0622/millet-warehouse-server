import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm'
import { db, sqlite } from '../db/index.js'
import {
  categories,
  characters,
  inventoryItemCharacters,
  inventoryItems,
  ips,
  personalCollectionStocks,
  series as seriesTable,
  themes as themesTable
} from '../db/schema.js'
import { notFound, ok } from '../lib/http.js'
import { writeOperationLog } from '../lib/audit.js'
import { getCollectionOrderBy } from '../lib/sorting.js'
import { requireMenu } from '../plugins/auth.js'

const requireCollectionMenu = requireMenu('menu:collection')

const itemIdSchema = z.object({
  id: z
    .string()
    .regex(/^\d+$/, '无效的商品 ID')
    .transform((value) => Number(value))
    .refine((value) => Number.isSafeInteger(value) && value > 0, '无效的商品 ID')
})

const collectionQuerySchema = z.object({
  current: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().min(1).max(100).default(10),
  keyword: z.string().trim().optional(),
  ip: z.string().trim().optional(),
  role: z.string().trim().optional(),
  category: z.string().trim().optional(),
  series: z.string().trim().optional(),
  theme: z.string().trim().optional(),
  sortBy: z.enum(['category', 'series', 'quantity']).optional(),
  sortOrder: z.enum(['asc', 'desc']).optional()
})

const addCollectionSchema = z.object({
  inventoryItemId: z.number().int().positive('请选择要收藏的商品'),
  quantity: z.number().int('收藏数量必须是整数').min(1, '收藏数量至少为 1').max(99999, '收藏数量过大'),
  note: z.string().trim().max(200, '备注最多 200 个字').default('')
})

const batchAddCollectionSchema = z.object({
  ids: z
    .array(
      z
        .number()
        .int('无效的商品 ID')
        .positive('无效的商品 ID')
    )
    .min(1, '请选择要添加的商品')
    .max(200, '一次最多添加 200 款商品'),
  quantity: z.number().int('收藏数量必须是整数').min(1, '收藏数量至少为 1').max(99999, '收藏数量过大'),
  note: z.string().trim().max(200, '备注最多 200 个字').default('')
})

const collectionIdsSchema = z.object({
  ids: z
    .array(
      z
        .number()
        .int('无效的商品 ID')
        .positive('无效的商品 ID')
    )
    .min(1, '请选择要操作的商品')
    .max(200, '一次最多操作 200 款商品')
})

const batchUpdateCollectionNoteSchema = collectionIdsSchema.extend({
  note: z.string().trim().max(200, '备注最多 200 个字').default('')
})

type ValueStatRow = { name: string; value: number; quantity: number; skuCount: number }

/** 按 IP、品类、系列、角色汇总货值：数量 × 单价后降序排列 */
function aggregateValueStats(
  rows: Array<{
    ip: string
    category: string
    series: string | null
    role: string
    price: number
    quantity: number
  }>
) {
  const ipMap = new Map<string, ValueStatRow>()
  const categoryMap = new Map<string, ValueStatRow>()
  const seriesMap = new Map<string, ValueStatRow>()
  const roleMap = new Map<string, ValueStatRow>()
  const add = (map: Map<string, ValueStatRow>, name: string, value: number, quantity: number) => {
    const item = map.get(name) ?? { name, value: 0, quantity: 0, skuCount: 0 }
    item.value += value
    item.quantity += quantity
    item.skuCount += 1
    map.set(name, item)
  }
  for (const row of rows) {
    const quantity = Number(row.quantity || 0)
    const value = Number(row.price || 0) * quantity
    add(ipMap, row.ip || '未分类 IP', value, quantity)
    add(categoryMap, row.category || '未分类品类', value, quantity)
    add(seriesMap, row.series || '未分类系列', value, quantity)
    add(roleMap, row.role || '未标注角色', value, quantity)
  }
  const sortList = (map: Map<string, ValueStatRow>) =>
    [...map.values()]
      .map((row) => ({ ...row, value: Math.round(row.value * 100) / 100 }))
      .sort((a, b) => b.value - a.value || b.quantity - a.quantity || a.name.localeCompare(b.name))
  const byIp = sortList(ipMap)
  const byCategory = sortList(categoryMap)
  const bySeries = sortList(seriesMap)
  const byRole = sortList(roleMap)
  const totalValue = byIp.reduce((sum, row) => sum + row.value, 0)
  return { totalValue: Math.round(totalValue * 100) / 100, byIp, byCategory, bySeries, byRole }
}

const updateCollectionSchema = z.object({
  quantity: z.number().int('收藏数量必须是整数').min(1, '收藏数量至少为 1').max(99999, '收藏数量过大'),
  note: z.string().trim().max(200, '备注最多 200 个字').optional()
})

function attachRoles<
  T extends { id: number; category: string; series: string | null; style?: string | null }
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
    const parts = [row.series, row.category, role].filter(Boolean)
    const style = (row.style ?? '').trim()
    return { ...row, role, name: `${parts.join(' · ')}${style ? `（${style}）` : ''}` }
  })
}

function collectionBaseQuery() {
  return db
    .select({
      inventoryItemId: personalCollectionStocks.inventoryItemId,
      quantity: personalCollectionStocks.quantity,
      note: personalCollectionStocks.note,
      updatedAt: personalCollectionStocks.updatedAt,
      id: inventoryItems.id,
      sku: inventoryItems.sku,
      imageUrl: inventoryItems.imageUrl,
      price: inventoryItems.price,
      status: inventoryItems.status,
      archiveNote: inventoryItems.note,
      ip: ips.name,
      category: categories.name,
      series: seriesTable.name,
      theme: themesTable.name,
      style: inventoryItems.style
    })
    .from(personalCollectionStocks)
    .innerJoin(inventoryItems, eq(personalCollectionStocks.inventoryItemId, inventoryItems.id))
    .innerJoin(ips, eq(inventoryItems.ipId, ips.id))
    .innerJoin(categories, eq(inventoryItems.categoryId, categories.id))
    .leftJoin(seriesTable, eq(inventoryItems.seriesId, seriesTable.id))
    .leftJoin(themesTable, eq(inventoryItems.themeId, themesTable.id))
}

function findCollectionItem(itemId: number, userId: number) {
  const row = collectionBaseQuery()
    .where(
      and(
        eq(personalCollectionStocks.userId, userId),
        eq(personalCollectionStocks.inventoryItemId, itemId)
      )
    )
    .get()
  if (!row) return undefined
  return attachRoles([row])[0]
}

function buildCollectionConditions(
  userId: number,
  query: z.infer<typeof collectionQuerySchema>
): SQL[] {
  const conditions: SQL[] = [eq(personalCollectionStocks.userId, userId)]
  if (query.keyword) {
    const like = `%${query.keyword.toLowerCase()}%`
    conditions.push(sql`(
      lower(${inventoryItems.sku}) like ${like}
      or lower(${categories.name}) like ${like}
      or lower(coalesce(${seriesTable.name}, '')) like ${like}
      or lower(coalesce(${themesTable.name}, '')) like ${like}
      or lower(${personalCollectionStocks.note}) like ${like}
      or exists (
        select 1
        from inventory_item_characters ic
        inner join characters c on c.id = ic.character_id
        where ic.inventory_item_id = ${inventoryItems.id}
          and lower(c.name) like ${like}
      )
    )`)
  }
  if (query.ip) conditions.push(eq(ips.name, query.ip))
  if (query.category) {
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
  if (query.role) {
    conditions.push(sql`exists (
      select 1
      from inventory_item_characters ic
      inner join characters c on c.id = ic.character_id
      where ic.inventory_item_id = ${inventoryItems.id}
        and c.name = ${query.role}
    )`)
  }
  return conditions
}

export async function collectionRoutes(app: FastifyInstance) {
  /** 当前账号的个人收藏列表：每个账号只看自己的收藏 */
  app.get('/api/collection', { preHandler: requireCollectionMenu }, async (request, reply) => {
    const query = collectionQuerySchema.parse(request.query)
    const userId = request.user.sub
    const conditions = buildCollectionConditions(userId, query)
    const where = and(...conditions)
    const start = (query.current - 1) * query.size

    const summaryRow = db
      .select({
        totalSku: sql<number>`count(*)`,
        totalQuantity: sql<number>`coalesce(sum(${personalCollectionStocks.quantity}), 0)`,
        totalValue: sql<number>`coalesce(sum(${inventoryItems.price} * ${personalCollectionStocks.quantity}), 0)`
      })
      .from(personalCollectionStocks)
      .innerJoin(inventoryItems, eq(personalCollectionStocks.inventoryItemId, inventoryItems.id))
      .innerJoin(ips, eq(inventoryItems.ipId, ips.id))
      .innerJoin(categories, eq(inventoryItems.categoryId, categories.id))
      .leftJoin(seriesTable, eq(inventoryItems.seriesId, seriesTable.id))
      .leftJoin(themesTable, eq(inventoryItems.themeId, themesTable.id))
      .where(where)
      .get()

    const rows = collectionBaseQuery()
      .where(where)
      .orderBy(...getCollectionOrderBy(query))
      .limit(query.size)
      .offset(start)
      .all()

    return ok(reply, {
      items: attachRoles(rows),
      total: Number(summaryRow?.totalSku ?? 0),
      current: query.current,
      size: query.size,
      summary: {
        totalSku: Number(summaryRow?.totalSku ?? 0),
        totalQuantity: Number(summaryRow?.totalQuantity ?? 0),
        totalValue: Number(summaryRow?.totalValue ?? 0)
      }
    })
  })

  /** 当前账号个人库存数量映射：供添加收藏时显示已有库存 */
  app.get(
    '/api/collection/quantities',
    { preHandler: requireCollectionMenu },
    async (request, reply) => {
      const rows = db
        .select({
          inventoryItemId: personalCollectionStocks.inventoryItemId,
          quantity: personalCollectionStocks.quantity
        })
        .from(personalCollectionStocks)
        .where(eq(personalCollectionStocks.userId, request.user.sub))
        .all()
      return ok(reply, rows)
    }
  )

  /** 当前账号个人库存的货值统计：按筛选后的品类 / 系列 / 角色汇总 */
  app.get(
    '/api/collection/value-stats',
    { preHandler: requireCollectionMenu },
    async (request, reply) => {
      const query = collectionQuerySchema.parse(request.query)
      const conditions = buildCollectionConditions(request.user.sub, query)
      const rows = attachRoles(collectionBaseQuery().where(and(...conditions)).all())
      return ok(
        reply,
        aggregateValueStats(
          rows.map((row) => ({
            ip: row.ip,
            category: row.category,
            series: row.series,
            role: row.role,
            price: Number(row.price),
            quantity: Number(row.quantity)
          }))
        )
      )
    }
  )

  /** 加入收藏：同一商品已存在时累加数量 */
  app.post('/api/collection', { preHandler: requireCollectionMenu }, async (request, reply) => {
    const input = addCollectionSchema.parse(request.body)
    const userId = request.user.sub
    const archive = db
      .select({ id: inventoryItems.id, sku: inventoryItems.sku })
      .from(inventoryItems)
      .where(eq(inventoryItems.id, input.inventoryItemId))
      .get()
    if (!archive) throw notFound('商品档案不存在或已被删除')

    const existing = findCollectionItem(input.inventoryItemId, userId)
    const now = new Date().toISOString()
    if (existing) {
      db.update(personalCollectionStocks)
        .set({
          quantity: existing.quantity + input.quantity,
          note: input.note || existing.note,
          updatedAt: now
        })
        .where(
          and(
            eq(personalCollectionStocks.userId, userId),
            eq(personalCollectionStocks.inventoryItemId, input.inventoryItemId)
          )
        )
        .run()
    } else {
      db.insert(personalCollectionStocks)
        .values({
          userId,
          inventoryItemId: input.inventoryItemId,
          quantity: input.quantity,
          note: input.note,
          updatedAt: now
        })
        .run()
    }

    const updated = findCollectionItem(input.inventoryItemId, userId)
    writeOperationLog(request, {
      module: 'collection',
      action: 'create',
      targetType: 'collection_item',
      targetId: input.inventoryItemId,
      targetName: updated?.name ?? archive.sku,
      summary: `收藏商品「${updated?.name ?? archive.sku}」${input.quantity} 件${
        existing ? `（原 ${existing.quantity} 件 → ${updated?.quantity ?? 0} 件）` : ''
      }`,
      detail: {
        sku: archive.sku,
        quantity: input.quantity,
        beforeQuantity: existing?.quantity ?? 0,
        afterQuantity: updated?.quantity ?? 0,
        note: updated?.note ?? ''
      }
    })

    return ok(reply, updated, existing ? '收藏数量已累加' : '已加入收藏')
  })

  /** 批量添加收藏：多选商品，统一数量与备注；已存在的商品累加数量 */
  app.post('/api/collection/batch', { preHandler: requireCollectionMenu }, async (request, reply) => {
    const input = batchAddCollectionSchema.parse(request.body)
    const userId = request.user.sub
    const ids = [...new Set(input.ids)]
    const archives = db
      .select({ id: inventoryItems.id, sku: inventoryItems.sku })
      .from(inventoryItems)
      .where(inArray(inventoryItems.id, ids))
      .all()
    if (archives.length !== ids.length) {
      throw notFound('部分商品不存在或已被删除，请刷新后重试')
    }
    const archiveMap = new Map(archives.map((row) => [row.id, row]))

    const now = new Date().toISOString()
    const updatedList = sqlite.transaction(() => {
      const list = []
      for (const id of ids) {
        const archive = archiveMap.get(id)!
        const existing = findCollectionItem(id, userId)
        if (existing) {
          db.update(personalCollectionStocks)
            .set({
              quantity: existing.quantity + input.quantity,
              note: input.note || existing.note,
              updatedAt: now
            })
            .where(
              and(
                eq(personalCollectionStocks.userId, userId),
                eq(personalCollectionStocks.inventoryItemId, id)
              )
            )
            .run()
        } else {
          db.insert(personalCollectionStocks)
            .values({
              userId,
              inventoryItemId: id,
              quantity: input.quantity,
              note: input.note,
              updatedAt: now
            })
            .run()
        }
        const updated = findCollectionItem(id, userId)
        writeOperationLog(request, {
          module: 'collection',
          action: 'create',
          targetType: 'collection_item',
          targetId: id,
          targetName: updated?.name ?? archive.sku,
          summary: `收藏商品「${updated?.name ?? archive.sku}」${input.quantity} 件${
            existing ? `（原 ${existing.quantity} 件 → ${updated?.quantity ?? 0} 件）` : ''
          }`,
          detail: {
            sku: archive.sku,
            quantity: input.quantity,
            beforeQuantity: existing?.quantity ?? 0,
            afterQuantity: updated?.quantity ?? 0,
            note: updated?.note ?? '',
            batch: true
          }
        })
        if (updated) list.push(updated)
      }
      return list
    })()

    return ok(reply, updatedList, `已为 ${ids.length} 款商品各添加 ${input.quantity} 件`)
  })

  /** 批量修改收藏备注：只改备注，不改数量 */
  app.put(
    '/api/collection/batch-note',
    { preHandler: requireCollectionMenu },
    async (request, reply) => {
      const input = batchUpdateCollectionNoteSchema.parse(request.body)
      const userId = request.user.sub
      const ids = [...new Set(input.ids)]
      const owned = db
        .select({ inventoryItemId: personalCollectionStocks.inventoryItemId })
        .from(personalCollectionStocks)
        .where(
          and(
            eq(personalCollectionStocks.userId, userId),
            inArray(personalCollectionStocks.inventoryItemId, ids)
          )
        )
        .all()
      if (owned.length !== ids.length) {
        throw notFound('部分商品不在你的收藏中，请刷新后重试')
      }

      const now = new Date().toISOString()
      const updatedList = sqlite.transaction(() => {
        const list = []
        for (const id of ids) {
          const existing = findCollectionItem(id, userId)
          db.update(personalCollectionStocks)
            .set({ note: input.note, updatedAt: now })
            .where(
              and(
                eq(personalCollectionStocks.userId, userId),
                eq(personalCollectionStocks.inventoryItemId, id)
              )
            )
            .run()
          const updated = findCollectionItem(id, userId)
          writeOperationLog(request, {
            module: 'collection',
            action: 'update',
            targetType: 'collection_item',
            targetId: id,
            targetName: updated?.name ?? existing?.name ?? '',
            summary: `批量修改收藏备注「${updated?.name ?? existing?.name ?? ''}」${
              (existing?.note ?? '') === input.note
                ? '（备注未变化）'
                : `：${existing?.note || '无'} → ${input.note || '无'}`
            }`,
            detail: {
              before: { note: existing?.note ?? '' },
              after: { note: input.note },
              batch: true
            }
          })
          if (updated) list.push(updated)
        }
        return list
      })()

      return ok(reply, updatedList, `已修改 ${ids.length} 款收藏的备注`)
    }
  )

  /** 批量移除收藏：只移出当前账号的个人库存，不影响档案与可出售库存 */
  app.post(
    '/api/collection/batch-remove',
    { preHandler: requireCollectionMenu },
    async (request, reply) => {
      const input = collectionIdsSchema.parse(request.body)
      const userId = request.user.sub
      const ids = [...new Set(input.ids)]
      const owned = db
        .select({ inventoryItemId: personalCollectionStocks.inventoryItemId })
        .from(personalCollectionStocks)
        .where(
          and(
            eq(personalCollectionStocks.userId, userId),
            inArray(personalCollectionStocks.inventoryItemId, ids)
          )
        )
        .all()
      if (owned.length !== ids.length) {
        throw notFound('部分商品不在你的收藏中，请刷新后重试')
      }

      sqlite.transaction(() => {
        for (const id of ids) {
          const existing = findCollectionItem(id, userId)
          db.delete(personalCollectionStocks)
            .where(
              and(
                eq(personalCollectionStocks.userId, userId),
                eq(personalCollectionStocks.inventoryItemId, id)
              )
            )
            .run()
          writeOperationLog(request, {
            module: 'collection',
            action: 'delete',
            targetType: 'collection_item',
            targetId: id,
            targetName: existing?.name ?? '',
            summary: `批量移除收藏「${existing?.name ?? ''}」（${existing?.quantity ?? 0} 件）`,
            detail: { quantity: existing?.quantity ?? 0, note: existing?.note ?? '', batch: true }
          })
        }
      })()

      return ok(reply, null, `已移除 ${ids.length} 款收藏`)
    }
  )

  /** 编辑收藏数量与备注 */
  app.put('/api/collection/:id', { preHandler: requireCollectionMenu }, async (request, reply) => {
    const { id } = itemIdSchema.parse(request.params)
    const input = updateCollectionSchema.parse(request.body)
    const userId = request.user.sub
    const existing = findCollectionItem(id, userId)
    if (!existing) throw notFound('该商品不在你的收藏中')

    const now = new Date().toISOString()
    const nextNote = input.note === undefined ? existing.note : input.note
    db.update(personalCollectionStocks)
      .set({ quantity: input.quantity, note: nextNote, updatedAt: now })
      .where(
        and(
          eq(personalCollectionStocks.userId, userId),
          eq(personalCollectionStocks.inventoryItemId, id)
        )
      )
      .run()

    const updated = findCollectionItem(id, userId)
    const changes: string[] = []
    if (existing.quantity !== input.quantity) {
      changes.push(`数量 ${existing.quantity} → ${input.quantity}`)
    }
    if (existing.note !== nextNote) changes.push('备注已修改')
    writeOperationLog(request, {
      module: 'collection',
      action: 'update',
      targetType: 'collection_item',
      targetId: id,
      targetName: updated?.name ?? existing.name,
      summary: `编辑收藏「${updated?.name ?? existing.name}」${changes.length > 0 ? `：${changes.join('，')}` : ''}`,
      detail: {
        before: { quantity: existing.quantity, note: existing.note },
        after: { quantity: updated?.quantity ?? input.quantity, note: nextNote }
      }
    })

    return ok(reply, updated, '收藏已保存')
  })

  /** 从个人收藏中移除（不影响公共商品档案与可出售库存） */
  app.delete('/api/collection/:id', { preHandler: requireCollectionMenu }, async (request, reply) => {
    const { id } = itemIdSchema.parse(request.params)
    const userId = request.user.sub
    const existing = findCollectionItem(id, userId)
    if (!existing) throw notFound('该商品不在你的收藏中')

    db.delete(personalCollectionStocks)
      .where(
        and(
          eq(personalCollectionStocks.userId, userId),
          eq(personalCollectionStocks.inventoryItemId, id)
        )
      )
      .run()

    writeOperationLog(request, {
      module: 'collection',
      action: 'delete',
      targetType: 'collection_item',
      targetId: id,
      targetName: existing.name,
      summary: `移除收藏「${existing.name}」（${existing.quantity} 件）`,
      detail: { quantity: existing.quantity, note: existing.note }
    })

    return ok(reply, null, '已移出收藏')
  })
}
