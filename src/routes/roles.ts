import type { FastifyInstance } from 'fastify'
import { asc, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '../db/index.js'
import { roles, users } from '../db/schema.js'
import { badRequest, conflict, notFound, ok } from '../lib/http.js'
import { writeOperationLog } from '../lib/audit.js'
import {
  BUTTON_PERMISSIONS,
  MENU_PERMISSIONS,
  isButtonPermission,
  isMenuPermission,
  normalizeMenus,
  normalizePermissions,
  parseMenusJson,
  parsePermissionsJson
} from '../lib/permissions.js'
import { requireMenu } from '../plugins/auth.js'

const requireRoleMenu = requireMenu('menu:roles')

const paramsSchema = z.object({
  id: z.coerce.number().int().positive('角色 ID 不正确')
})

const roleNameSchema = z
  .string()
  .trim()
  .min(2, '角色名称至少 2 个字符')
  .max(20, '角色名称最多 20 个字符')
const roleDescSchema = z.string().trim().max(100, '角色描述最多 100 个字符')

const createRoleSchema = z.object({
  name: roleNameSchema,
  code: z.string().trim().max(30, '角色编码最多 30 个字符').optional(),
  description: roleDescSchema.optional(),
  permissions: z.array(z.string()).optional(),
  menus: z.array(z.string()).optional()
})

const updateRoleSchema = z.object({
  name: roleNameSchema.optional(),
  description: roleDescSchema.optional(),
  permissions: z.array(z.string()).optional(),
  menus: z.array(z.string()).optional()
})

type RoleRow = typeof roles.$inferSelect

function normalizeInputPermissions(input: string[] | undefined) {
  if (input === undefined) return undefined
  const invalid = input.filter((item) => !isButtonPermission(item))
  if (invalid.length > 0) throw badRequest(`未知权限：${[...new Set(invalid)].join('、')}`)
  return normalizePermissions(input)
}

function normalizeInputMenus(input: string[] | undefined) {
  if (input === undefined) return undefined
  const invalid = input.filter((item) => !isMenuPermission(item))
  if (invalid.length > 0) throw badRequest(`未知菜单权限：${[...new Set(invalid)].join('、')}`)
  return normalizeMenus(input)
}

function countUsers(roleCode: string) {
  const row = db
    .select({ count: sql<number>`count(*)` })
    .from(users)
    .where(eq(users.role, roleCode))
    .get()
  return Number(row?.count ?? 0)
}

function serializeRole(row: RoleRow) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    permissions:
      row.code === 'R_SUPER' ? [...BUTTON_PERMISSIONS] : parsePermissionsJson(row.permissions),
    menus: row.code === 'R_SUPER' ? [...MENU_PERMISSIONS] : parseMenusJson(row.menus),
    userCount: countUsers(row.code),
    builtin: row.isBuiltin === 1,
    isSuper: row.code === 'R_SUPER',
    createdAt: row.createdAt
  }
}

function generateRoleCode() {
  for (let i = 0; i < 20; i++) {
    const code = `R_CUSTOM_${Math.random().toString(36).slice(2, 8).toUpperCase()}`
    const exists = db.select({ id: roles.id }).from(roles).where(eq(roles.code, code)).get()
    if (!exists) return code
  }
  throw badRequest('生成角色编码失败，请重试')
}

export async function roleRoutes(app: FastifyInstance) {
  /** 角色列表：每个角色及其菜单、操作权限和关联账号数量 */
  app.get('/api/roles', { preHandler: requireRoleMenu }, async (_request, reply) => {
    const rows = db.select().from(roles).orderBy(asc(roles.sortOrder), asc(roles.id)).all()
    return ok(reply, {
      permissions: [...BUTTON_PERMISSIONS],
      menus: [...MENU_PERMISSIONS],
      roles: rows.map(serializeRole)
    })
  })

  /** 新增自定义角色 */
  app.post('/api/roles', { preHandler: requireRoleMenu }, async (request, reply) => {
    const input = createRoleSchema.parse(request.body)
    let code = input.code?.trim() || ''
    if (code) {
      if (!/^[A-Za-z][A-Za-z0-9_]{1,29}$/.test(code)) {
        throw badRequest('角色编码需以字母开头，只含字母、数字和下划线，长度 2-30')
      }
      code = code.toUpperCase()
      const duplicate = db.select({ id: roles.id }).from(roles).where(eq(roles.code, code)).get()
      if (duplicate) throw conflict('该角色编码已存在')
    } else {
      code = generateRoleCode()
    }

    const permissions = normalizeInputPermissions(input.permissions) ?? []
    const menus = normalizeInputMenus(input.menus) ?? []
    const maxSort = db
      .select({ value: sql<number>`coalesce(max(${roles.sortOrder}), 0)` })
      .from(roles)
      .get()
    const inserted = db
      .insert(roles)
      .values({
        code,
        name: input.name,
        description: input.description ?? '',
        permissions: JSON.stringify(permissions),
        menus: JSON.stringify(menus),
        sortOrder: Number(maxSort?.value ?? 0) + 1,
        isBuiltin: 0,
        createdAt: new Date().toISOString()
      })
      .returning()
      .get()
    writeOperationLog(request, {
      module: 'roles',
      action: 'create',
      targetType: 'role',
      targetId: inserted.id,
      targetName: `${inserted.name}（${inserted.code}）`,
      summary: `新增角色「${inserted.name}」（${inserted.code}），菜单 ${menus.length} 项、操作 ${permissions.length} 项`,
      detail: { code: inserted.code, name: inserted.name, description: inserted.description, menus, permissions }
    })
    return ok(reply, serializeRole(inserted), '角色已新增')
  })

  /** 编辑角色名称 / 描述 / 菜单权限 / 操作权限 */
  app.put('/api/roles/:id', { preHandler: requireRoleMenu }, async (request, reply) => {
    const { id } = paramsSchema.parse(request.params)
    const input = updateRoleSchema.parse(request.body)
    const target = db.select().from(roles).where(eq(roles.id, id)).get()
    if (!target) throw notFound('角色不存在')

    const nextPermissions = normalizeInputPermissions(input.permissions)
    const nextMenus = normalizeInputMenus(input.menus)
    if (target.code === 'R_SUPER') {
      if (
        nextPermissions !== undefined &&
        nextPermissions.length !== BUTTON_PERMISSIONS.length
      ) {
        throw badRequest('超级管理员固定拥有全部操作权限，不能取消权限')
      }
      if (nextMenus !== undefined && nextMenus.length !== MENU_PERMISSIONS.length) {
        throw badRequest('超级管理员固定拥有全部菜单权限，不能取消菜单')
      }
    }

    const patch: Partial<Pick<RoleRow, 'name' | 'description' | 'permissions' | 'menus'>> = {}
    if (input.name !== undefined) patch.name = input.name
    if (input.description !== undefined) patch.description = input.description
    if (nextPermissions !== undefined) patch.permissions = JSON.stringify(nextPermissions)
    if (nextMenus !== undefined) patch.menus = JSON.stringify(nextMenus)
    if (Object.keys(patch).length === 0) throw badRequest('没有需要更新的内容')

    db.update(roles).set(patch).where(eq(roles.id, id)).run()
    const updated = db.select().from(roles).where(eq(roles.id, id)).get()
    if (!updated) throw notFound('角色不存在')
    const changes: string[] = []
    if (target.name !== updated.name) changes.push(`名称 ${target.name} → ${updated.name}`)
    if (nextPermissions !== undefined) changes.push(`操作权限 ${nextPermissions.length} 项`)
    if (nextMenus !== undefined) changes.push(`菜单权限 ${nextMenus.length} 项`)
    if (input.description !== undefined && target.description !== updated.description) {
      changes.push('修改了描述')
    }
    writeOperationLog(request, {
      module: 'roles',
      action: 'update',
      targetType: 'role',
      targetId: id,
      targetName: `${updated.name}（${updated.code}）`,
      summary: `编辑角色「${updated.name}」（${updated.code}）${changes.length > 0 ? `：${changes.join('，')}` : ''}`,
      detail: {
        before: {
          name: target.name,
          description: target.description,
          menus: target.menus,
          permissions: target.permissions
        },
        after: {
          name: updated.name,
          description: updated.description,
          menus: updated.menus,
          permissions: updated.permissions
        }
      }
    })
    return ok(reply, serializeRole(updated), '角色已更新')
  })

  /** 删除自定义角色（内置角色或仍有账号使用时不能删除） */
  app.delete('/api/roles/:id', { preHandler: requireRoleMenu }, async (request, reply) => {
    const { id } = paramsSchema.parse(request.params)
    const target = db.select().from(roles).where(eq(roles.id, id)).get()
    if (!target) throw notFound('角色不存在')
    if (target.isBuiltin === 1) throw badRequest('内置角色不能删除')
    const count = countUsers(target.code)
    if (count > 0) throw badRequest(`该角色下还有 ${count} 个账号，请先调整账号角色`)
    db.delete(roles).where(eq(roles.id, id)).run()
    writeOperationLog(request, {
      module: 'roles',
      action: 'delete',
      targetType: 'role',
      targetId: id,
      targetName: `${target.name}（${target.code}）`,
      summary: `删除角色「${target.name}」（${target.code}）`,
      detail: { code: target.code, name: target.name }
    })
    return ok(reply, null, '角色已删除')
  })
}
