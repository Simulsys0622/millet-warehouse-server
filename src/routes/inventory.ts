import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { and, eq, getTableColumns, ne } from 'drizzle-orm'
import { db, getOrCreateIpId, resetInventoryToSeed } from '../db/index.js'
import { inventoryItems, ips } from '../db/schema.js'
import { env } from '../env.js'
import { AppError, conflict, notFound, ok } from '../lib/http.js'
import { requireAuth } from '../plugins/auth.js'

const CATEGORIES = [
  '吧唧',
  '亚克力立牌',
  '亚克力挂件',
  '色纸',
  '毛绒玩偶',
  '手办模型',
  '收藏卡牌',
  '文具周边'
] as const

/** 前端 InventoryForm 对应的请求体校验（Zod） */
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
  role: z.string().trim().max(80, '角色最多 80 个字符').default(''),
  category: z.enum(CATEGORIES),
  spec: z.string().trim().min(1, '请填写规格').max(60, '规格最多 60 个字符'),
  price: z.number().min(0, '售价不能小于 0').max(9999999, '售价过大'),
  stock: z.number().int('库存数量必须是整数').min(0, '库存数量不能小于 0'),
  safetyStock: z.number().int('安全库存必须是整数').min(0, '安全库存不能小于 0'),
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

/** 返回给前端的库存商品：包含 ip_id 对应的 ip 名称，保持 InventoryItem.ip 字段兼容 */
function baseQuery() {
  return db
    .select({ ...getTableColumns(inventoryItems), ip: ips.name })
    .from(inventoryItems)
    .innerJoin(ips, eq(inventoryItems.ipId, ips.id))
}

function findById(id: number) {
  return baseQuery().where(eq(inventoryItems.id, id)).get()
}

function listAll() {
  return baseQuery().orderBy(inventoryItems.id).all()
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

    const { ip: ipName, ...fields } = input
    const ipId = getOrCreateIpId(ipName)
    const now = new Date().toISOString()
    const inserted = db
      .insert(inventoryItems)
      .values({ ...fields, ipId, createdAt: now, updatedAt: now })
      .returning({ id: inventoryItems.id })
      .get()
    return ok(reply, findById(inserted.id), '商品已新增')
  })

  app.put('/api/inventory/:id', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params)
    const input = inventoryInputSchema.parse(request.body)
    const existing = findById(id)
    if (!existing) throw notFound('商品不存在或已被删除')
    ensureSkuAvailable(input.sku, id)

    const { ip: ipName, ...fields } = input
    const ipId = getOrCreateIpId(ipName)
    db.update(inventoryItems)
      .set({ ...fields, ipId, updatedAt: new Date().toISOString() })
      .where(eq(inventoryItems.id, id))
      .run()

    return ok(reply, findById(id), '库存信息已保存')
  })

  app.delete('/api/inventory/:id', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params)
    const existing = findById(id)
    if (!existing) throw notFound('商品不存在或已被删除')
    db.delete(inventoryItems).where(eq(inventoryItems.id, id)).run()
    return ok(reply, null, '商品已删除')
  })

  /** 重置示例数据：会覆盖所有库存记录，生产环境可通过 ALLOW_RESET_DEMO=false 关闭 */
  app.post('/api/inventory/reset-demo', { preHandler: requireAuth }, async (request, reply) => {
    if (!env.allowResetDemo) throw new AppError('当前环境已关闭「重置示例数据」功能', 403)
    if (!['R_SUPER', 'R_ADMIN'].includes(request.user.role)) {
      throw new AppError('没有权限重置示例数据', 403)
    }
    resetInventoryToSeed()
    return ok(reply, listAll(), '示例数据已重置')
  })
}
