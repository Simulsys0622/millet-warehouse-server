import Fastify from 'fastify'
import cors from '@fastify/cors'
import multipart from '@fastify/multipart'
import fastifyStatic from '@fastify/static'
import fs from 'node:fs'
import { ZodError } from 'zod'
import { env } from './env.js'
import { initDatabase } from './db/index.js'
import { registerAuth } from './plugins/auth.js'
import { authRoutes } from './routes/auth.js'
import { inventoryRoutes } from './routes/inventory.js'
import { masterDataRoutes } from './routes/master-data.js'
import { profileRoutes } from './routes/profile.js'
import { salesRoutes } from './routes/sales.js'
import { uploadRoutes } from './routes/uploads.js'
import { userRoutes } from './routes/users.js'
import { roleRoutes } from './routes/roles.js'
import { logRoutes } from './routes/logs.js'
import { collectionRoutes } from './routes/collection.js'
import { AppError } from './lib/http.js'
import { cleanupOrphanedUploads } from './lib/uploads.js'

export async function buildApp() {
  initDatabase()

  const app = Fastify({
    logger: env.isTest ? false : env.isProd ? true : { level: 'info' }
  })

  await app.register(cors, {
    origin: env.corsOrigins.length > 0 ? env.corsOrigins : true
  })
  await app.register(multipart, {
    limits: { fileSize: 5 * 1024 * 1024, files: 1 }
  })

  // 注意：错误处理器必须在注册子路由之前设置，子上下文才能继承到
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return reply
        .code(error.statusCode)
        .send({ code: error.statusCode, msg: error.message, data: null })
    }
    if (error instanceof ZodError) {
      return reply.code(400).send({
        code: 400,
        msg: error.issues[0]?.message || '请求参数不正确',
        data: null
      })
    }

    const err = error as Error & { statusCode?: number }
    const statusCode = typeof err.statusCode === 'number' ? err.statusCode : 500

    if (statusCode >= 500) {
      request.log.error(error)
      return reply.code(500).send({ code: 500, msg: '服务器内部错误', data: null })
    }

    return reply.code(statusCode).send({
      code: statusCode,
      msg: err.message || '请求失败',
      data: null
    })
  })

  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ code: 404, msg: '接口不存在', data: null })
  )

  // 商品图片等业务文件由后端托管；/api/uploads/... 沿用现有 /api 代理，无需额外反代规则
  fs.mkdirSync(env.uploadDir, { recursive: true })
  const cleanup = cleanupOrphanedUploads()
  if (cleanup.deleted > 0) app.log.info({ count: cleanup.deleted }, 'Removed orphaned uploaded images')
  if (cleanup.failed > 0) app.log.warn({ count: cleanup.failed }, 'Some orphaned images could not be removed')
  await app.register(fastifyStatic, {
    root: env.uploadDir,
    prefix: '/api/uploads/'
  })

  await registerAuth(app)
  await app.register(authRoutes)
  await app.register(inventoryRoutes)
  await app.register(masterDataRoutes)
  await app.register(profileRoutes)
  await app.register(userRoutes)
  await app.register(roleRoutes)
  await app.register(logRoutes)
  await app.register(collectionRoutes)
  await app.register(salesRoutes)
  await app.register(uploadRoutes)

  app.get('/api/health', async () => ({
    code: 200,
    msg: 'ok',
    data: { status: 'up', time: new Date().toISOString() }
  }))

  return app
}
