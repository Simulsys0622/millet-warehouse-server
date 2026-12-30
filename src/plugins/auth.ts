import jwt from '@fastify/jwt'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { eq } from 'drizzle-orm'
import { env } from '../env.js'
import { db } from '../db/index.js'
import { roles, users } from '../db/schema.js'
import {
  BUTTON_PERMISSIONS,
  BUILTIN_ROLE_DEFAULTS,
  BUILTIN_ROLE_DEFAULT_MENUS,
  MENU_PERMISSIONS,
  isButtonPermission,
  parseMenusJson,
  parsePermissionsJson,
  type ButtonPermission,
  type MenuPermission
} from '../lib/permissions.js'

export { BUTTON_PERMISSIONS, MENU_PERMISSIONS, isButtonPermission }
export type { ButtonPermission, MenuPermission }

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

/** 账号最终生效的操作权限 = 所属角色当前配置的权限 */
export function getPermissionsForUser(user: { role: string }): ButtonPermission[] {
  return getPermissionsForRole(user.role)
}

/** 读取角色当前配置的菜单栏权限；超级管理员固定拥有全部菜单 */
export function getMenusForRole(roleCode: string): MenuPermission[] {
  if (roleCode === 'R_SUPER') return [...MENU_PERMISSIONS]
  const roleRow = getRoleRow(roleCode)
  if (roleRow) {
    if (roleRow.menus != null) return parseMenusJson(roleRow.menus)
    return [...(BUILTIN_ROLE_DEFAULT_MENUS[roleCode] ?? [])]
  }
  return [...(BUILTIN_ROLE_DEFAULT_MENUS[roleCode] ?? [])]
}

export function getMenusForUser(user: { role: string }): MenuPermission[] {
  return getMenusForRole(user.role)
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

/** 路由 preHandler：满足任意一个操作权限即可 */
export function requireAnyPermission(permissions: ButtonPermission[]) {
  return async function anyPermissionGuard(request: FastifyRequest, reply: FastifyReply) {
    try {
      await request.jwtVerify()
    } catch {
      return reply.code(401).send({ code: 401, msg: '登录已过期，请重新登录', data: null })
    }
    const userRow = db.select().from(users).where(eq(users.id, request.user.sub)).get()
    if (!userRow) {
      return reply.code(401).send({ code: 401, msg: '用户不存在，请重新登录', data: null })
    }
    const effective = getPermissionsForUser(userRow)
    if (!permissions.some((permission) => effective.includes(permission))) {
      return reply.code(403).send({ code: 403, msg: '当前账号没有执行此操作的权限', data: null })
    }
  }
}

/** 路由 preHandler：校验登录，并检查当前账号所属角色是否具备菜单栏权限 */
export function requireMenu(menu: MenuPermission) {
  return async function menuGuard(request: FastifyRequest, reply: FastifyReply) {
    try {
      await request.jwtVerify()
    } catch {
      return reply.code(401).send({ code: 401, msg: '登录已过期，请重新登录', data: null })
    }
    const userRow = db.select().from(users).where(eq(users.id, request.user.sub)).get()
    if (!userRow) {
      return reply.code(401).send({ code: 401, msg: '用户不存在，请重新登录', data: null })
    }
    if (!getMenusForUser(userRow).includes(menu)) {
      return reply.code(403).send({ code: 403, msg: '当前账号没有访问此页面的权限', data: null })
    }
  }
}
