import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { operationLogs } from '../db/schema.js'
import { badRequest, ok } from '../lib/http.js'
import { parseListParam } from '../lib/query.js'
import { requireMenu } from '../plugins/auth.js'

const logsQuerySchema = z.object({
  current: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().min(1).max(100).default(20),
  module: z.string().trim().optional(),
  keyword: z.string().trim().optional(),
  startDate: z.string().trim().optional(),
  endDate: z.string().trim().optional()
})

/** 日期筛选按北京时间自然日，与销售记录保持一致 */
const CST_OFFSET_MS = 8 * 60 * 60 * 1000

function parseCstDayStart(dateStr: string) {
  const d = new Date(`${dateStr}T00:00:00+08:00`)
  if (Number.isNaN(d.getTime())) throw badRequest('日期格式不正确')
  return d.toISOString()
}

function parseDetail(raw: string) {
  if (!raw) return null
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return raw
  }
}

export async function logRoutes(app: FastifyInstance) {
  /** 操作日志列表：仅拥有「操作日志」菜单权限的角色可查看 */
  app.get('/api/logs', { preHandler: requireMenu('menu:logs') }, async (request, reply) => {
    const query = logsQuerySchema.parse(request.query)
    const conditions = []
    if (query.module) {
      const modules = parseListParam(query.module)
      conditions.push(
        modules.length === 1
          ? eq(operationLogs.module, modules[0])
          : inArray(operationLogs.module, modules)
      )
    }
    if (query.keyword) {
      const like = `%${query.keyword.toLowerCase()}%`
      conditions.push(sql`(
        lower(${operationLogs.summary}) like ${like}
        or lower(${operationLogs.targetName}) like ${like}
        or lower(${operationLogs.username}) like ${like}
        or lower(${operationLogs.displayName}) like ${like}
        or lower(${operationLogs.detail}) like ${like}
      )`)
    }
    if (query.startDate) {
      conditions.push(gte(operationLogs.createdAt, parseCstDayStart(query.startDate)))
    }
    if (query.endDate) {
      const dayStart = parseCstDayStart(query.endDate)
      const nextDay = new Date(new Date(dayStart).getTime() + 24 * 60 * 60 * 1000)
      conditions.push(lt(operationLogs.createdAt, nextDay.toISOString()))
    }
    const where = conditions.length > 0 ? and(...conditions) : undefined

    const totalRow = db
      .select({ total: sql<number>`count(*)` })
      .from(operationLogs)
      .where(where)
      .get()
    const rows = db
      .select()
      .from(operationLogs)
      .where(where)
      .orderBy(desc(operationLogs.createdAt), desc(operationLogs.id))
      .limit(query.size)
      .offset((query.current - 1) * query.size)
      .all()

    return ok(reply, {
      total: Number(totalRow?.total ?? 0),
      items: rows.map((row) => ({
        ...row,
        dateKey: new Date(new Date(row.createdAt).getTime() + CST_OFFSET_MS)
          .toISOString()
          .slice(0, 10),
        detail: parseDetail(row.detail)
      }))
    })
  })
}
