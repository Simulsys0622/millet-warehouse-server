import type { FastifyRequest } from 'fastify'
import { db } from '../db/index.js'
import { operationLogs } from '../db/schema.js'

export interface OperationLogInput {
  module: 'inventory' | 'merch' | 'sales' | 'master-data' | 'users' | 'roles' | 'collection'
  action: string
  targetType?: string
  targetId?: number | null
  targetName?: string
  summary: string
  detail?: unknown
}

/** 写入操作日志；日志失败不影响主流程 */
export function writeOperationLog(request: FastifyRequest, input: OperationLogInput) {
  try {
    const user = request.user
    db.insert(operationLogs)
      .values({
        userId: user?.sub ?? 0,
        username: user?.username ?? '',
        displayName: user?.name ?? '',
        module: input.module,
        action: input.action,
        targetType: input.targetType ?? '',
        targetId: input.targetId ?? null,
        targetName: input.targetName ?? '',
        summary: input.summary,
        detail: input.detail === undefined ? '' : JSON.stringify(input.detail),
        createdAt: new Date().toISOString()
      })
      .run()
  } catch (error) {
    request.log.warn({ err: error }, '写入操作日志失败')
  }
}
