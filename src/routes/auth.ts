import type { FastifyInstance } from 'fastify'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import { eq, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { users } from '../db/schema.js'
import { conflict, ok } from '../lib/http.js'
import {
  getMenusForUser,
  getPasswordStamp,
  getPermissionsForUser,
  getRoleName,
  requireAuth
} from '../plugins/auth.js'

const loginSchema = z.object({
  userName: z.string().trim().min(1, '请输入账号'),
  password: z.string().min(1, '请输入密码')
})

const registerSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(2, '用户名长度不能少于 2 个字符')
    .max(20, '用户名长度不能超过 20 个字符'),
  userName: z
    .string()
    .trim()
    .min(3, '账号长度不能少于 3 个字符')
    .max(20, '账号长度不能超过 20 个字符'),
  password: z.string().min(6, '密码长度不能少于 6 位').max(100, '密码长度不能超过 100 位')
})

export async function authRoutes(app: FastifyInstance) {
  /** 注册：新账号默认为普通用户，注册后回登录页手动登录 */
  app.post('/api/auth/register', async (request, reply) => {
    const body = registerSchema.parse(request.body)
    const existing = db
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.username}) = ${body.userName.toLowerCase()}`)
      .get()
    if (existing) throw conflict('该账号已被注册')

    const inserted = db
      .insert(users)
      .values({
        username: body.userName,
        passwordHash: bcrypt.hashSync(body.password, 10),
        displayName: body.displayName,
        role: 'R_USER',
        createdAt: new Date().toISOString()
      })
      .returning({ id: users.id, username: users.username })
      .get()
    return ok(reply, { userId: inserted.id, userName: inserted.username }, '注册成功')
  })

  /** 登录：返回 { token, refreshToken }，与前端 src/api/auth.ts 的期望一致 */
  app.post('/api/auth/login', async (request, reply) => {
    const body = loginSchema.parse(request.body)
    const userRow = db
      .select()
      .from(users)
      .where(sql`lower(${users.username}) = ${body.userName.toLowerCase()}`)
      .get()

    if (!userRow) {
      return reply.code(401).send({ code: 401, msg: '账号或密码不正确', data: null })
    }

    const matched = await bcrypt.compare(body.password, userRow.passwordHash)
    if (!matched) {
      return reply.code(401).send({ code: 401, msg: '账号或密码不正确', data: null })
    }

    const payload = {
      sub: userRow.id,
      username: userRow.username,
      name: userRow.displayName,
      role: userRow.role,
      pwv: getPasswordStamp(userRow.passwordHash)
    }
    const token = app.jwt.sign(payload)
    const refreshToken = app.jwt.sign(payload, { expiresIn: '30d' })

    return ok(reply, { token, refreshToken })
  })

  /** 当前登录用户信息：前端路由守卫通过它拿 roles */
  app.get('/api/user/info', { preHandler: requireAuth }, async (request, reply) => {
    const userRow = db.select().from(users).where(eq(users.id, request.user.sub)).get()
    if (!userRow) {
      return reply.code(401).send({ code: 401, msg: '用户不存在，请重新登录', data: null })
    }
    return ok(reply, {
      userId: userRow.id,
      userName: userRow.displayName,
      username: userRow.username,
      roles: [userRow.role],
      roleName: getRoleName(userRow.role),
      buttons: getPermissionsForUser(userRow),
      menus: getMenusForUser(userRow),
      avatar: userRow.avatarUrl || '',
      createdAt: userRow.createdAt
    })
  })

  /** 退出登录：JWT 无状态，前端清掉本地 token 即可，这个接口主要为了语义完整 */
  app.post('/api/auth/logout', async (_request, reply) => ok(reply, null))
}
