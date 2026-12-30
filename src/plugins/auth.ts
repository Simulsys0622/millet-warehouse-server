import jwt from '@fastify/jwt'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { eq } from 'drizzle-orm'
import { env } from '../env.js'
import { db } from '../db/index.js'
import { roles, users } from '../db/schema.js'
import {
  BUTTON_PERMISSIONS,
  BUILTIN_ROLE_DEFAULTS,
  isButtonPermission,
  parsePermissionsJson,
  type ButtonPermission
} from '../lib/permissions.js'

export { BUTTON_PERMISSIONS, isButtonPermission }
export type { ButtonPermission }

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

export function getRoleRow(code: string) {
  return db.select().from(roles).where(eq(roles.code, code)).get()
}

/** 读取角色当前配置的权限；超级管理员固定拥有全部权限 */
export function getPermissionsForRole(roleCode: string): ButtonPermission[] {
  if (roleCode === 'R_SUPER') return [...BUTTON_PERMISSIONS]
  const roleRow = getRoleRow(roleCode)
  if (roleRow) return parsePermissionsJson(roleRow.permissions)
  return [...(BUILTIN_ROLE_DEFAULTS[roleCode] ?? [])]
}

/** 账号最终生效的权限 = 所属角色当前配置的权限 */
export function getPermissionsForUser(user: { role: string }): ButtonPermission[] {
  return getPermissionsForRole(user.role)
}

export function getRoleName(roleCode: string): string {
  return getRoleRow(roleCode)?.name ?? roleCode
}

/** 路由 preHandler：校验登录，并检查当前账号所属角色是否具备按钮权限 */
export function requirePermission(permission: ButtonPermission) {
  return async function permissionGuard(request: FastifyRequest, reply: FastifyReply) {
    try {
      await request.jwtVerify()
    } catch {
      return reply.code(401).send({ code: 401, msg: '登录已过期，请重新登录', data: null })
    }
    const userRow = db.select().from(users).where(eq(users.id, request.user.sub)).get()
    if (!userRow) {
      return reply.code(401).send({ code: 401, msg: '用户不存在，请重新登录', data: null })
    }
    if (!getPermissionsForUser(userRow).includes(permission)) {
      return reply.code(403).send({ code: 403, msg: '当前账号没有执行此操作的权限', data: null })
    }
  }
}

/** 路由 preHandler：仅管理员 / 超级管理员可访问用户与角色管理接口 */
export async function requireAdmin(request: FastifyRequest, reply: FastifyReply) {
  try {
    await request.jwtVerify()
  } catch {
    return reply.code(401).send({ code: 401, msg: '登录已过期，请重新登录', data: null })
  }
  const userRow = db
    .select({ role: users.role })
    .from(users)
    .where(eq(users.id, request.user.sub))
    .get()
  if (!userRow) {
    return reply.code(401).send({ code: 401, msg: '用户不存在，请重新登录', data: null })
  }
  if (userRow.role !== 'R_SUPER' && userRow.role !== 'R_ADMIN') {
    return reply.code(403).send({ code: 403, msg: '只有管理员可以管理用户与角色', data: null })
  }
}
