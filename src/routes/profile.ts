import type { FastifyInstance } from 'fastify'
import type { MultipartFile } from '@fastify/multipart'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '../db/index.js'
import { users } from '../db/schema.js'
import { env } from '../env.js'
import { AppError, badRequest, notFound, ok } from '../lib/http.js'
import {
  getMenusForUser,
  getPermissionsForUser,
  getRoleName,
  requireAuth
} from '../plugins/auth.js'

const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif'
}

const AVATAR_URL_PREFIX = '/api/uploads/avatars/'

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

function removeLocalAvatar(url: string) {
  if (!url.startsWith(AVATAR_URL_PREFIX)) return
  const fileName = url.slice(AVATAR_URL_PREFIX.length)
  if (!/^avatar-\d+-\d+-[a-f0-9]{8}\.(jpg|png|webp|gif)$/.test(fileName)) return
  if (path.basename(fileName) !== fileName) return
  try {
    fs.rmSync(path.join(env.uploadDir, 'avatars', fileName), { force: true })
  } catch {
    // 旧头像文件删除失败不影响资料更新
  }
}

function toUserInfo(userRow: typeof users.$inferSelect) {
  return {
    userId: userRow.id,
    userName: userRow.displayName,
    username: userRow.username,
    roles: [userRow.role],
    roleName: getRoleName(userRow.role),
    buttons: getPermissionsForUser(userRow),
    menus: getMenusForUser(userRow),
    avatar: userRow.avatarUrl || '',
    createdAt: userRow.createdAt
  }
}

const updateProfileSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(2, '显示名称至少 2 个字符')
    .max(20, '显示名称最多 20 个字符')
    .optional(),
  avatar: z
    .string()
    .trim()
    .max(500, '头像地址过长')
    .refine(
      (value) => value === '' || value.startsWith(AVATAR_URL_PREFIX) || /^https?:\/\//i.test(value),
      '头像地址不正确'
    )
    .optional()
})

export async function profileRoutes(app: FastifyInstance) {
  /** 更新当前账号资料：显示名称 / 头像 */
  app.put('/api/user/profile', { preHandler: requireAuth }, async (request, reply) => {
    const input = updateProfileSchema.parse(request.body)
    const userId = request.user.sub
    const existing = db.select().from(users).where(eq(users.id, userId)).get()
    if (!existing) throw notFound('用户不存在或已被删除')

    if (input.displayName === undefined && input.avatar === undefined) {
      throw badRequest('没有需要更新的资料')
    }

    const nextDisplayName = input.displayName ?? existing.displayName
    const nextAvatar = input.avatar === undefined ? existing.avatarUrl || '' : input.avatar
    db.update(users)
      .set({ displayName: nextDisplayName, avatarUrl: nextAvatar })
      .where(eq(users.id, userId))
      .run()

    if (existing.avatarUrl && existing.avatarUrl !== nextAvatar) {
      removeLocalAvatar(existing.avatarUrl)
    }

    const updated = db.select().from(users).where(eq(users.id, userId)).get()
    if (!updated) throw notFound('用户不存在或已被删除')
    return ok(reply, toUserInfo(updated), '个人资料已保存')
  })

  /** 上传头像：保存到 uploads/avatars，返回可写入用户资料的地址 */
  app.post('/api/uploads/avatar', { preHandler: requireAuth }, async (request, reply) => {
    let part: MultipartFile | undefined
    try {
      part = await request.file()
    } catch (error) {
      if (isFileTooLarge(error)) throw new AppError('图片不能超过 5MB', 413)
      throw badRequest('请选择图片文件（multipart/form-data，字段名 file）')
    }
    if (!part) throw badRequest('请选择要上传的头像图片')

    const extension = IMAGE_EXTENSIONS[part.mimetype]
    if (!extension) {
      part.file.resume()
      throw badRequest('只支持 JPG、PNG、WebP、GIF 图片')
    }

    const directory = path.join(env.uploadDir, 'avatars')
    fs.mkdirSync(directory, { recursive: true })
    const fileName = `avatar-${request.user.sub}-${Date.now()}-${randomUUID().slice(0, 8)}.${extension}`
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

    return ok(reply, { url: `${AVATAR_URL_PREFIX}${fileName}` }, '头像已上传')
  })
}
