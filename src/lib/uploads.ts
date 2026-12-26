import fs from 'node:fs'
import path from 'node:path'
import { sqlite } from '../db/index.js'
import { env } from '../env.js'

const MERCH_UPLOAD_URL_PREFIX = '/api/uploads/merch/'
const MANAGED_IMAGE_FILE = /^upload-\d+-[a-f0-9]{8}\.(jpg|png|webp|gif)$/
const ORPHAN_RETENTION_MS = 24 * 60 * 60 * 1000

function getManagedImagePath(url: string): string | undefined {
  if (!url.startsWith(MERCH_UPLOAD_URL_PREFIX)) return
  const fileName = url.slice(MERCH_UPLOAD_URL_PREFIX.length)
  if (!MANAGED_IMAGE_FILE.test(fileName) || path.basename(fileName) !== fileName) return
  return path.join(env.uploadDir, 'merch', fileName)
}

function isImageReferenced(url: string): boolean {
  return Boolean(
    sqlite.prepare('SELECT 1 FROM inventory_items WHERE image_url = ? LIMIT 1').get(url)
  )
}

/** 删除不再被任何商品档案引用的后端上传图片；外链和旧格式文件一律不处理。 */
export function removeUploadIfUnreferenced(url: string): boolean {
  const filePath = getManagedImagePath(url)
  if (!filePath || isImageReferenced(url)) return false
  fs.rmSync(filePath, { force: true })
  return true
}

/**
 * 清理 24 小时前上传、但最终没有关联到商品的图片。
 * 只处理新命名规则的后端上传文件，避免碰触历史文件或手动放置的图片。
 */
export function cleanupOrphanedUploads(now = Date.now()): { deleted: number; failed: number } {
  const directory = path.join(env.uploadDir, 'merch')
  if (!fs.existsSync(directory)) return { deleted: 0, failed: 0 }

  let deleted = 0
  let failed = 0
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !MANAGED_IMAGE_FILE.test(entry.name)) continue
    const url = `${MERCH_UPLOAD_URL_PREFIX}${entry.name}`
    if (isImageReferenced(url)) continue

    try {
      const filePath = path.join(directory, entry.name)
      if (now - fs.statSync(filePath).mtimeMs < ORPHAN_RETENTION_MS) continue
      fs.rmSync(filePath)
      deleted++
    } catch {
      failed++
    }
  }
  return { deleted, failed }
}
