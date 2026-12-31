import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { and, desc, eq, gte, inArray, lt, sql, type SQL } from 'drizzle-orm'
import { db } from '../db/index.js'
import {
  categories,
  characters,
  inventoryItemCharacters,
  inventoryItems,
  inventorySaleStocks,
  ips,
  sales,
  series as seriesTable,
  users
} from '../db/schema.js'
import { badRequest, notFound, ok } from '../lib/http.js'
import { writeOperationLog } from '../lib/audit.js'
import { requireAnyPermission, requireAuth, requirePermission } from '../plugins/auth.js'

const CST_OFFSET_MS = 8 * 60 * 60 * 1000

const idParamsSchema = z.object({
  id: z
    .string()
    .regex(/^\d+$/, '无效的 ID')
    .transform((value) => Number(value))
    .refine((value) => Number.isSafeInteger(value) && value > 0, '无效的 ID')
})

const dateStringSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD')

const createSaleSchema = z.object({
  inventoryItemId: z.number().int().positive('请选择售出商品'),
  quantity: z.number().int('售出数量必须是整数').min(1, '售出数量至少为 1').max(99999, '售出数量过大'),
  unitPrice: z.number().min(0, '成交单价不能小于 0').max(9999999, '成交单价过大'),
  channel: z.string().trim().max(30, '销售渠道最多 30 个字符').default(''),
  buyer: z.string().trim().max(60, '买家最多 60 个字符').default(''),
  note: z.string().trim().max(200, '备注最多 200 个字符').default(''),
  soldAt: z.string().trim().max(40, '售出时间格式不正确').optional()
})

const salesPageQuerySchema = z.object({
  current: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().min(1).max(100).default(10),
  keyword: z.string().trim().optional(),
  channel: z.string().trim().optional(),
  startDate: dateStringSchema.optional(),
  endDate: dateStringSchema.optional()
})

const nowIso = () => new Date().toISOString()

/** 售出时间未传时默认当前时间；支持 datetime-local 与 ISO 字符串 */
function parseSoldAt(value?: string) {
  if (!value) return nowIso()
  const normalized = value.includes('T') ? value : value.replace(' ', 'T')
  const parsed = new Date(normalized)
  if (Number.isNaN(parsed.getTime())) throw badRequest('售出时间格式不正确')
  return parsed.toISOString()
}

/** 按北京时间（UTC+8）返回 YYYY-MM-DD，用于今日 / 本月 / 趋势统计 */
function cstDateKey(iso: string) {
  return new Date(new Date(iso).getTime() + CST_OFFSET_MS).toISOString().slice(0, 10)
}

function parseCstDayStart(dateStr: string) {
  const d = new Date(`${dateStr}T00:00:00+08:00`)
  if (Number.isNaN(d.getTime())) throw badRequest('日期格式不正确')
  return d.toISOString()
}

const saleSelect = {
  id: sales.id,
  inventoryItemId: sales.inventoryItemId,
  quantity: sales.quantity,
  unitPrice: sales.unitPrice,
  unitCost: sales.unitCost,
  totalAmount: sales.totalAmount,
  channel: sales.channel,
  buyer: sales.buyer,
  note: sales.note,
  soldAt: sales.soldAt,
  createdAt: sales.createdAt,
  sku: inventoryItems.sku,
  imageUrl: inventoryItems.imageUrl,
  itemPrice: inventoryItems.price,
  ip: ips.name,
  category: categories.name,
  series: seriesTable.name,
  style: inventoryItems.style,
  sellerName: users.displayName,
  sellerUsername: users.username
}

function baseSaleQuery() {
  return db
    .select(saleSelect)
    .from(sales)
    .innerJoin(inventoryItems, eq(sales.inventoryItemId, inventoryItems.id))
    .innerJoin(ips, eq(inventoryItems.ipId, ips.id))
    .innerJoin(categories, eq(inventoryItems.categoryId, categories.id))
    .leftJoin(seriesTable, eq(inventoryItems.seriesId, seriesTable.id))
    .innerJoin(users, eq(sales.userId, users.id))
}

/** 给售出记录补上商品角色、完整展示名称、成本金额与利润 */
function attachSaleDetails<
  T extends {
    inventoryItemId: number
    category: string
    series: string | null
    style?: string | null
    quantity: number
    totalAmount: number
    unitCost: number
  }
>(rows: T[]) {
  const map = new Map<number, string[]>()
  if (rows.length > 0) {
    const ids = [...new Set(rows.map((row) => row.inventoryItemId))]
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
    const role = (map.get(row.inventoryItemId) ?? []).join(' / ')
    const style = (row.style ?? '').trim()
    const itemName = `${[row.series, row.category, role].filter(Boolean).join(' · ')}${style ? `（${style}）` : ''}`
    const quantity = Number(row.quantity || 0)
    const totalAmount = Number(row.totalAmount || 0)
    const unitCost = Number(row.unitCost || 0)
    const costAmount = Math.round(unitCost * quantity * 100) / 100
    const profit = Math.round((totalAmount - costAmount) * 100) / 100
    return { ...row, role, itemName, costAmount, profit }
  })
}

function getSaleById(id: number) {
  const row = baseSaleQuery().where(eq(sales.id, id)).get()
  if (!row) return undefined
  return attachSaleDetails([row])[0]
}

function buildSaleConditions(query: z.infer<typeof salesPageQuerySchema>) {
  const conditions: SQL[] = []
  if (query.keyword) {
    const like = `%${query.keyword.toLowerCase()}%`
    conditions.push(sql`(
      lower(${inventoryItems.sku}) like ${like}
      or lower(${categories.name}) like ${like}
      or lower(coalesce(${seriesTable.name}, '')) like ${like}
      or lower(${users.displayName}) like ${like}
      or lower(${users.username}) like ${like}
      or exists (
        select 1
        from inventory_item_characters ic
        inner join characters c on c.id = ic.character_id
        where ic.inventory_item_id = ${inventoryItems.id}
          and lower(c.name) like ${like}
      )
    )`)
  }
  if (query.channel) conditions.push(eq(sales.channel, query.channel))
  if (query.startDate) conditions.push(gte(sales.soldAt, parseCstDayStart(query.startDate)))
  if (query.endDate) {
    const nextDay = new Date(new Date(parseCstDayStart(query.endDate)).getTime() + 24 * 60 * 60 * 1000)
    conditions.push(lt(sales.soldAt, nextDay.toISOString()))
  }
  return conditions
}

export async function salesRoutes(app: FastifyInstance) {
  /** 销售记录分页列表 + 当前筛选条件下的汇总 */
  app.get('/api/sales', { preHandler: requireAuth }, async (request, reply) => {
    const query = salesPageQuerySchema.parse(request.query)
    if (query.startDate && query.endDate && query.startDate > query.endDate) {
      throw badRequest('开始日期不能晚于结束日期')
    }
    const conditions = buildSaleConditions(query)
    const where = conditions.length > 0 ? and(...conditions) : undefined
    const start = (query.current - 1) * query.size

    const countRow = db
      .select({
        total: sql<number>`count(*)`,
        totalQuantity: sql<number>`coalesce(sum(${sales.quantity}), 0)`,
        totalAmount: sql<number>`coalesce(sum(${sales.totalAmount}), 0)`,
        totalCost: sql<number>`coalesce(sum(${sales.unitCost} * ${sales.quantity}), 0)`,
        totalProfit: sql<number>`coalesce(sum(${sales.totalAmount} - ${sales.unitCost} * ${sales.quantity}), 0)`
      })
      .from(sales)
      .innerJoin(inventoryItems, eq(sales.inventoryItemId, inventoryItems.id))
      .innerJoin(ips, eq(inventoryItems.ipId, ips.id))
      .innerJoin(categories, eq(inventoryItems.categoryId, categories.id))
      .leftJoin(seriesTable, eq(inventoryItems.seriesId, seriesTable.id))
      .innerJoin(users, eq(sales.userId, users.id))
      .where(where)
      .get()

    const rows = baseSaleQuery()
      .where(where)
      .orderBy(desc(sales.soldAt), desc(sales.id))
      .limit(query.size)
      .offset(start)
      .all()

    const total = Number(countRow?.total ?? 0)
    const totalAmount = Number(countRow?.totalAmount ?? 0)
    const totalQuantity = Number(countRow?.totalQuantity ?? 0)
    const totalCost = Math.round(Number(countRow?.totalCost ?? 0) * 100) / 100
    const totalProfit = Math.round(Number(countRow?.totalProfit ?? 0) * 100) / 100

    return ok(reply, {
      items: attachSaleDetails(rows),
      total,
      current: query.current,
      size: query.size,
      summary: {
        totalRecords: total,
        totalQuantity,
        totalAmount,
        totalCost,
        totalProfit,
        avgAmount: total > 0 ? totalAmount / total : 0
      }
    })
  })

  /** 工作台收入统计：累计 / 本月 / 今日收入、近 14 天趋势与最近售出 */
  app.get('/api/sales/stats', { preHandler: requireAuth }, async (_request, reply) => {
    const rows = db
      .select({
        quantity: sales.quantity,
        totalAmount: sales.totalAmount,
        unitCost: sales.unitCost,
        soldAt: sales.soldAt
      })
      .from(sales)
      .all()

    const nowCst = new Date(Date.now() + CST_OFFSET_MS)
    const todayKey = nowCst.toISOString().slice(0, 10)
    const monthKey = todayKey.slice(0, 7)

    let totalRevenue = 0
    let totalCost = 0
    let totalProfit = 0
    let totalQuantity = 0
    let totalRecords = 0
    let monthRevenue = 0
    let monthCost = 0
    let monthProfit = 0
    let monthQuantity = 0
    let monthRecords = 0
    let todayRevenue = 0
    let todayCost = 0
    let todayProfit = 0
    let todayQuantity = 0
    let todayRecords = 0

    const trendDays: Array<{ fullDate: string; date: string; amount: number; quantity: number }> = []
    for (let i = 13; i >= 0; i--) {
      const d = new Date(
        Date.UTC(nowCst.getUTCFullYear(), nowCst.getUTCMonth(), nowCst.getUTCDate() - i)
      )
      const fullDate = d.toISOString().slice(0, 10)
      trendDays.push({ fullDate, date: fullDate.slice(5), amount: 0, quantity: 0 })
    }
    const trendMap = new Map(trendDays.map((d) => [d.fullDate, d]))

    for (const row of rows) {
      const amount = Number(row.totalAmount || 0)
      const quantity = Number(row.quantity || 0)
      const cost = Number(row.unitCost || 0) * quantity
      const profit = amount - cost
      const key = cstDateKey(row.soldAt)
      totalRevenue += amount
      totalCost += cost
      totalProfit += profit
      totalQuantity += quantity
      totalRecords += 1
      if (key.startsWith(monthKey)) {
        monthRevenue += amount
        monthCost += cost
        monthProfit += profit
        monthQuantity += quantity
        monthRecords += 1
      }
      if (key === todayKey) {
        todayRevenue += amount
        todayCost += cost
        todayProfit += profit
        todayQuantity += quantity
        todayRecords += 1
      }
      const day = trendMap.get(key.slice(0, 10))
      if (day) {
        day.amount += amount
        day.quantity += quantity
      }
    }

    const recentRows = baseSaleQuery()
      .orderBy(desc(sales.soldAt), desc(sales.id))
      .limit(5)
      .all()

    const roundMoney = (value: number) => Math.round(value * 100) / 100

    return ok(reply, {
      totalRevenue: roundMoney(totalRevenue),
      totalCost: roundMoney(totalCost),
      totalProfit: roundMoney(totalProfit),
      totalQuantity,
      totalRecords,
      monthRevenue: roundMoney(monthRevenue),
      monthCost: roundMoney(monthCost),
      monthProfit: roundMoney(monthProfit),
      monthQuantity,
      monthRecords,
      todayRevenue: roundMoney(todayRevenue),
      todayCost: roundMoney(todayCost),
      todayProfit: roundMoney(todayProfit),
      todayQuantity,
      todayRecords,
      trend: trendDays.map(({ fullDate, date, amount, quantity }) => ({
        fullDate,
        date,
        amount: roundMoney(amount),
        quantity
      })),
      recent: attachSaleDetails(recentRows)
    })
  })

  /** 记录一笔售出：校验全店共享的可出售库存并自动扣减 */
  app.post(
    '/api/sales',
    { preHandler: requireAnyPermission(['sales:edit', 'inventory:sell']) },
    async (request, reply) => {
    const input = createSaleSchema.parse(request.body)
    const userId = request.user.sub
    const now = nowIso()

    const item = db
      .select({ id: inventoryItems.id, price: inventoryItems.price })
      .from(inventoryItems)
      .where(eq(inventoryItems.id, input.inventoryItemId))
      .get()
    if (!item) throw badRequest('售出商品不存在或已被删除')

    const stockRow = db
      .select({
        stock: inventorySaleStocks.stock,
        inInventory: inventorySaleStocks.inInventory
      })
      .from(inventorySaleStocks)
      .where(eq(inventorySaleStocks.inventoryItemId, input.inventoryItemId))
      .get()
    const available = stockRow?.stock ?? 0
    if (!stockRow || stockRow.inInventory !== 1 || available < input.quantity) {
      throw badRequest(`可出售库存不足，当前可售 ${available} 件`)
    }

    const soldAt = parseSoldAt(input.soldAt)
    const totalAmount = Math.round(input.unitPrice * input.quantity * 100) / 100

    const inserted = db.transaction((tx) => {
      const result = tx
        .insert(sales)
        .values({
          userId,
          inventoryItemId: input.inventoryItemId,
          quantity: input.quantity,
          unitPrice: input.unitPrice,
          unitCost: Number(item.price || 0),
          totalAmount,
          channel: input.channel,
          buyer: input.buyer,
          note: input.note,
          soldAt,
          createdAt: now
        })
        .returning({ id: sales.id })
        .get()

      tx.update(inventorySaleStocks)
        .set({ stock: available - input.quantity, inInventory: 1, updatedAt: now })
        .where(eq(inventorySaleStocks.inventoryItemId, input.inventoryItemId))
        .run()

      return result
    })

    const created = getSaleById(inserted.id)
    writeOperationLog(request, {
      module: 'sales',
      action: 'sale',
      targetType: 'sale',
      targetId: inserted.id,
      targetName: created?.itemName ?? '',
      summary: `售出「${created?.itemName ?? ''}」${input.quantity} 件，单价 ¥${input.unitPrice}，合计 ¥${totalAmount}（库存 ${available} → ${available - input.quantity}）`,
      detail: {
        inventoryItemId: input.inventoryItemId,
        quantity: input.quantity,
        unitPrice: input.unitPrice,
        totalAmount,
        channel: input.channel,
        buyer: input.buyer,
        note: input.note,
        soldAt,
        beforeStock: available,
        afterStock: available - input.quantity
      }
    })
    return ok(reply, created, '售出记录已创建')
    }
  )

  /** 撤销售出：删除记录并恢复当前账号库存 */
  app.delete(
    '/api/sales/:id',
    { preHandler: requirePermission('sales:edit') },
    async (request, reply) => {
      const { id } = idParamsSchema.parse(request.params)
      const existing = db.select().from(sales).where(eq(sales.id, id)).get()
      if (!existing) throw notFound('售出记录不存在或已被删除')
      const existingDetail = getSaleById(id)

      const now = nowIso()
      db.transaction((tx) => {
        tx.delete(sales).where(eq(sales.id, id)).run()
        const stockRow = tx
          .select({ stock: inventorySaleStocks.stock })
          .from(inventorySaleStocks)
          .where(eq(inventorySaleStocks.inventoryItemId, existing.inventoryItemId))
          .get()
        if (stockRow) {
          tx.update(inventorySaleStocks)
            .set({ stock: stockRow.stock + existing.quantity, inInventory: 1, updatedAt: now })
            .where(eq(inventorySaleStocks.inventoryItemId, existing.inventoryItemId))
            .run()
        } else {
          tx.insert(inventorySaleStocks)
            .values({
              inventoryItemId: existing.inventoryItemId,
              stock: existing.quantity,
              inInventory: 1,
              updatedAt: now
            })
            .run()
        }
      })

      writeOperationLog(request, {
        module: 'sales',
        action: 'cancel_sale',
        targetType: 'sale',
        targetId: id,
        targetName: existingDetail?.itemName ?? '',
        summary: `撤销售出「${existingDetail?.itemName ?? ''}」${existing.quantity} 件，金额 ¥${existing.totalAmount}，库存已恢复`,
        detail: {
          inventoryItemId: existing.inventoryItemId,
          quantity: existing.quantity,
          unitPrice: existing.unitPrice,
          totalAmount: existing.totalAmount,
          channel: existing.channel,
          buyer: existing.buyer,
          note: existing.note,
          soldAt: existing.soldAt
        }
      })

      return ok(reply, null, '已撤销售出并恢复库存')
    }
  )
}
