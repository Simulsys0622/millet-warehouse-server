import type { FastifyInstance } from 'fastify'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import { eq, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { users } from '../db/schema.js'
import { ok } from '../lib/http.js'
import { requireAuth } from '../plugins/auth.js'

const loginSchema = z.object({
  userName: z.string().trim().min(1, '请输入账号'),
  password: z.string().min(1, '请输入密码')
})

export async function authRoutes(app: FastifyInstance) {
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
      role: userRow.role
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
      email: userRow.email,
      roles: [userRow.role],
      buttons: ['add', 'edit', 'delete']
    })
  })

  /** 退出登录：JWT 无状态，前端清掉本地 token 即可，这个接口主要为了语义完整 */
  app.post('/api/auth/logout', async (_request, reply) => ok(reply, null))
}
