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

function detectImageMimeType(filePath: string): string | undefined {
  const file = fs.openSync(filePath, 'r')
  const header = Buffer.alloc(12)
  let bytesRead: number
  try {
    bytesRead = fs.readSync(file, header, 0, header.length, 0)
  } finally {
    fs.closeSync(file)
  }

  if (bytesRead >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytesRead >= 8 && header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return 'image/png'
  }
  if (bytesRead >= 6 && ['GIF87a', 'GIF89a'].includes(header.toString('ascii', 0, 6))) {
    return 'image/gif'
  }
  if (
    bytesRead >= 12 &&
    header.toString('ascii', 0, 4) === 'RIFF' &&
    header.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp'
  }
  return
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
    const fileName = `upload-${Date.now()}-${randomUUID().slice(0, 8)}.${extension}`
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
    if (detectImageMimeType(filePath) !== part.mimetype) {
      fs.rmSync(filePath, { force: true })
      throw badRequest('文件内容与图片格式不匹配或文件已损坏')
    }

    return ok(reply, { url: `/api/uploads/merch/${fileName}` }, '图片已上传')
  })
}
