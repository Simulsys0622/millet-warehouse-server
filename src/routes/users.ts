import type { FastifyInstance } from 'fastify'
import bcrypt from 'bcryptjs'
import { asc, eq, ne, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '../db/index.js'
import { roles, users } from '../db/schema.js'
import { badRequest, notFound, ok } from '../lib/http.js'
import { writeOperationLog } from '../lib/audit.js'
import { getPermissionsForUser, getRoleName, requireMenu } from '../plugins/auth.js'

const requireUserMenu = requireMenu('menu:users')

const paramsSchema = z.object({
  id: z.coerce.number().int().positive('账号 ID 不正确')
})

const displayNameSchema = z.string().trim().min(2, '显示名称至少 2 个字符').max(20, '显示名称最多 20 个字符')
const usernameSchema = z.string().trim().min(3, '账号长度不能少于 3 个字符').max(20, '账号长度不能超过 20 个字符')
const passwordSchema = z.string().min(6, '密码长度不能少于 6 位').max(100, '密码长度不能超过 100 位')

const createUserSchema = z.object({
  displayName: displayNameSchema,
  username: usernameSchema,
  password: passwordSchema,
  role: z.string().trim().min(1, '请选择角色')
})

const updateUserSchema = z.object({
  displayName: displayNameSchema.optional(),
  role: z.string().trim().min(1, '请选择角色').optional(),
  password: z.string().max(100, '密码长度不能超过 100 位').optional()
})

type UserRow = typeof users.$inferSelect

function ensureRoleExists(code: string) {
  const row = db.select({ code: roles.code }).from(roles).where(eq(roles.code, code)).get()
  if (!row) throw badRequest('所选角色不存在')
  return row.code
}

function serializeUser(row: UserRow, currentUserId: number) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    role: row.role,
    roleName: getRoleName(row.role),
    avatar: row.avatarUrl || '',
    createdAt: row.createdAt,
    isSelf: row.id === currentUserId,
    permissions: getPermissionsForUser(row)
  }
}

function isAdminRole(roleCode: string) {
  return roleCode === 'R_SUPER' || roleCode === 'R_ADMIN'
}

function countOtherAdmins(excludeId: number) {
  return db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(ne(users.id, excludeId))
    .all()
    .filter((row) => isAdminRole(row.role)).length
}

export async function userRoutes(app: FastifyInstance) {
  /** 用户管理列表 + 可选角色列表 */
  app.get('/api/users', { preHandler: requireUserMenu }, async (request, reply) => {
    const userRows = db.select().from(users).orderBy(asc(users.id)).all()
    const roleRows = db
      .select({ code: roles.code, name: roles.name })
      .from(roles)
      .orderBy(asc(roles.sortOrder), asc(roles.id))
      .all()
    return ok(reply, {
      roles: roleRows,
      users: userRows.map((row) => serializeUser(row, request.user.sub))
    })
  })

  /** 新增账号 */
  app.post('/api/users', { preHandler: requireUserMenu }, async (request, reply) => {
    const input = createUserSchema.parse(request.body)
    const roleCode = ensureRoleExists(input.role)
    const existing = db
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.username}) = ${input.username.toLowerCase()}`)
      .get()
    if (existing) throw badRequest('该账号已存在')

    const inserted = db
      .insert(users)
      .values({
        username: input.username,
        passwordHash: bcrypt.hashSync(input.password, 10),
        displayName: input.displayName,
        role: roleCode,
        createdAt: new Date().toISOString()
      })
      .returning()
      .get()
    writeOperationLog(request, {
      module: 'users',
      action: 'create',
      targetType: 'user',
      targetId: inserted.id,
      targetName: `${inserted.displayName}（@${inserted.username}）`,
      summary: `新增账号「${inserted.displayName}」（@${inserted.username}），角色 ${roleCode}`,
      detail: { username: inserted.username, displayName: inserted.displayName, role: roleCode }
    })
    return ok(reply, serializeUser(inserted, request.user.sub), '账号已创建')
  })

  /** 编辑账号：显示名称 / 所属角色 / 重置密码 */
  app.put('/api/users/:id', { preHandler: requireUserMenu }, async (request, reply) => {
    const { id } = paramsSchema.parse(request.params)
    const input = updateUserSchema.parse(request.body)
    const target = db.select().from(users).where(eq(users.id, id)).get()
    if (!target) throw notFound('账号不存在')

    const nextRole = input.role ? ensureRoleExists(input.role) : target.role
    if (nextRole !== target.role) {
      if (target.id === request.user.sub) throw badRequest('不能修改当前登录账号的角色')
      if (target.role === 'R_SUPER') throw badRequest('超级管理员账号不能修改角色')
      if (isAdminRole(target.role) && countOtherAdmins(target.id) === 0) {
        throw badRequest('至少需要保留一个管理员账号')
      }
    }

    const patch: Partial<Pick<UserRow, 'displayName' | 'role' | 'passwordHash'>> = {}
    if (input.displayName !== undefined) patch.displayName = input.displayName
    if (nextRole !== target.role) patch.role = nextRole
    if (input.password) patch.passwordHash = bcrypt.hashSync(passwordSchema.parse(input.password), 10)
    if (Object.keys(patch).length === 0) throw badRequest('没有需要更新的内容')

    db.update(users).set(patch).where(eq(users.id, id)).run()
    const updated = db.select().from(users).where(eq(users.id, id)).get()
    if (!updated) throw notFound('账号不存在')
    const changes: string[] = []
    if (target.displayName !== updated.displayName) {
      changes.push(`显示名称 ${target.displayName} → ${updated.displayName}`)
    }
    if (target.role !== updated.role) changes.push(`角色 ${target.role} → ${updated.role}`)
    if (Boolean(input.password)) changes.push('重置了密码')
    writeOperationLog(request, {
      module: 'users',
      action: input.password && Object.keys(patch).length === 1 ? 'reset_password' : 'update',
      targetType: 'user',
      targetId: id,
      targetName: `${updated.displayName}（@${updated.username}）`,
      summary: `编辑账号「${updated.displayName}」（@${updated.username}）${changes.length > 0 ? `：${changes.join('，')}` : ''}`,
      detail: {
        before: { displayName: target.displayName, role: target.role },
        after: { displayName: updated.displayName, role: updated.role },
        passwordChanged: Boolean(input.password)
      }
    })
    return ok(reply, serializeUser(updated, request.user.sub), '账号已更新')
  })

  /** 删除账号：不能删除自己或最后一个管理员 */
  app.delete('/api/users/:id', { preHandler: requireUserMenu }, async (request, reply) => {
    const { id } = paramsSchema.parse(request.params)
    const target = db.select().from(users).where(eq(users.id, id)).get()
    if (!target) throw notFound('账号不存在')
    if (target.id === request.user.sub) throw badRequest('不能删除当前登录账号')
    if (target.role === 'R_SUPER') throw badRequest('超级管理员账号不能删除')
    if (isAdminRole(target.role) && countOtherAdmins(target.id) === 0) {
      throw badRequest('至少需要保留一个管理员账号')
    }
    db.delete(users).where(eq(users.id, id)).run()
    writeOperationLog(request, {
      module: 'users',
      action: 'delete',
      targetType: 'user',
      targetId: id,
      targetName: `${target.displayName}（@${target.username}）`,
      summary: `删除账号「${target.displayName}」（@${target.username}）`,
      detail: { username: target.username, displayName: target.displayName, role: target.role }
    })
    return ok(reply, null, '账号已删除')
  })
}
