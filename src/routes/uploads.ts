import type { FastifyInstance } from 'fastify'
import type { MultipartFile } from '@fastify/multipart'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { env } from '../env.js'
import { AppError, badRequest, ok } from '../lib/http.js'
import { requireAuth } from '../plugins/auth.js'

const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif'
}

function isFileTooLarge(error: unknown): boolean {
  const e = error as { code?: string; statusCode?: number } | undefined
  return e?.code === 'FST_REQ_FILE_TOO_LARGE' || e?.statusCode === 413
}

export async function uploadRoutes(app: FastifyInstance) {
  /** 上传商品图片：multipart/form-data，字段名 file；返回可直接存入 imageUrl 的相对地址 */
  app.post('/api/uploads/image', { preHandler: requireAuth }, async (request, reply) => {
    let part: MultipartFile | undefined
    try {
      part = await request.file()
    } catch (error) {
      if (isFileTooLarge(error)) throw new AppError('图片不能超过 5MB', 413)
      throw badRequest('请选择图片文件（multipart/form-data，字段名 file）')
    }
    if (!part) throw badRequest('请选择要上传的图片')

    const extension = IMAGE_EXTENSIONS[part.mimetype]
    if (!extension) {
      part.file.resume()
      throw badRequest('只支持 JPG、PNG、WebP、GIF 图片')
    }

    const directory = path.join(env.uploadDir, 'merch')
    fs.mkdirSync(directory, { recursive: true })
    const fileName = `${Date.now()}-${randomUUID().slice(0, 8)}.${extension}`
    const filePath = path.join(directory, fileName)

    try {
      await pipeline(part.file, fs.createWriteStream(filePath))
    } catch (error) {
      fs.rmSync(filePath, { force: true })
      if (isFileTooLarge(error)) throw new AppError('图片不能超过 5MB', 413)
      throw error
    }
    if (part.file.truncated) {
      fs.rmSync(filePath, { force: true })
      throw new AppError('图片不能超过 5MB', 413)
    }

    return ok(reply, { url: `/api/uploads/merch/${fileName}` }, '图片已上传')
  })
}
