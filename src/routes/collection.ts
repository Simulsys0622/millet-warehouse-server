import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm'
import { db } from '../db/index.js'
import {
  categories,
  characters,
  inventoryItemCharacters,
  inventoryItems,
  ips,
  personalCollectionStocks,
  series as seriesTable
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
  sortBy: z.enum(['category', 'series', 'quantity']).optional(),
  sortOrder: z.enum(['asc', 'desc']).optional()
})

const addCollectionSchema = z.object({
  inventoryItemId: z.number().int().positive('请选择要收藏的商品'),
  quantity: z.number().int('收藏数量必须是整数').min(1, '收藏数量至少为 1').max(99999, '收藏数量过大'),
  note: z.string().trim().max(200, '备注最多 200 个字').default('')
})

const updateCollectionSchema = z.object({
  quantity: z.number().int('收藏数量必须是整数').min(1, '收藏数量至少为 1').max(99999, '收藏数量过大'),
  note: z.string().trim().max(200, '备注最多 200 个字').optional()
})

function attachRoles<
  T extends { id: number; category: string; series: string | null }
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
    return { ...row, role, name: parts.join(' · ') }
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
      series: seriesTable.name
    })
    .from(personalCollectionStocks)
    .innerJoin(inventoryItems, eq(personalCollectionStocks.inventoryItemId, inventoryItems.id))
    .innerJoin(ips, eq(inventoryItems.ipId, ips.id))
    .innerJoin(categories, eq(inventoryItems.categoryId, categories.id))
    .leftJoin(seriesTable, eq(inventoryItems.seriesId, seriesTable.id))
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
  if (query.category) conditions.push(eq(categories.name, query.category))
  if (query.series) conditions.push(eq(seriesTable.name, query.series))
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
