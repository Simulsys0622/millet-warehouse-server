import jwt from '@fastify/jwt'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { env } from '../env.js'

export interface AuthTokenPayload {
  /** users.id */
  sub: number
  username: string
  /** 显示名，如 星野店长 */
  name: string
  role: string
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: AuthTokenPayload
    user: AuthTokenPayload
  }
}

/**
 * 注册 JWT。
 * 注意：现有前端 request 拦截器把 accessToken 原样放进 Authorization 头（没有 Bearer 前缀），
 * 所以这里两种形式都接受。
 */
export async function registerAuth(app: FastifyInstance) {
  await app.register(jwt, {
    secret: env.jwtSecret,
    sign: { expiresIn: env.jwtExpiresIn as never },
    verify: {
      extractToken: (request) => {
        const header = request.headers.authorization
        if (!header) return
        return header.startsWith('Bearer ') ? header.slice(7) : header
      }
    }
  })
}

/** 路由 preHandler：校验 Authorization，失败返回 401 */
export async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
  try {
    await request.jwtVerify()
  } catch {
    return reply.code(401).send({ code: 401, msg: '登录已过期，请重新登录', data: null })
  }
}

export const BUTTON_PERMISSIONS = [
  'merch:add',
  'merch:edit',
  'merch:delete',
  'master-data:add',
  'master-data:edit',
  'master-data:delete'
] as const

export type ButtonPermission = (typeof BUTTON_PERMISSIONS)[number]

/** 管理员 / 超级管理员拥有周边与资料管理的编辑删除权限，普通账号只读 */
export function getPermissionsForRole(role: string): ButtonPermission[] {
  return role === 'R_SUPER' || role === 'R_ADMIN' ? [...BUTTON_PERMISSIONS] : []
}

/** 路由 preHandler：验证登录，并检查对应的按钮级权限 */
export function requirePermission(permission: ButtonPermission) {
  return async function permissionGuard(request: FastifyRequest, reply: FastifyReply) {
    try {
      await request.jwtVerify()
    } catch {
      return reply.code(401).send({ code: 401, msg: '登录已过期，请重新登录', data: null })
    }
    if (!getPermissionsForRole(request.user.role).includes(permission)) {
      return reply.code(403).send({ code: 403, msg: '当前账号没有执行此操作的权限', data: null })
    }
  }
}
