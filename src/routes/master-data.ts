import type { FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { and, eq, ne } from 'drizzle-orm'
import { db, sqlite } from '../db/index.js'
import {
  categories,
  characters,
  inventoryItemCharacters,
  inventoryItems,
  ips,
  series,
  themes
} from '../db/schema.js'
import { badRequest, notFound, ok } from '../lib/http.js'
import { writeOperationLog } from '../lib/audit.js'
import { requireAuth, requirePermission } from '../plugins/auth.js'

const idParamsSchema = z.object({
  id: z
    .string()
    .regex(/^\d+$/, '无效的 ID')
    .transform((value) => Number(value))
    .refine((value) => Number.isSafeInteger(value) && value > 0, '无效的 ID')
})

const sortOrderSchema = z.number().int('排序必须是整数').min(0, '排序不能小于 0').max(9999)

const categoryInputSchema = z.object({
  name: z.string().trim().min(1, '请输入品类名称').max(30, '品类名称最多 30 个字符'),
  parentId: z.number().int().positive('无效的上级品类').nullable().optional(),
  sortOrder: sortOrderSchema.default(0)
})

const themeInputSchema = z.object({
  ipId: z.number().int().positive('请选择所属 IP'),
  name: z.string().trim().min(1, '请输入主题名称').max(60, '主题名称最多 60 个字符'),
  sortOrder: sortOrderSchema.default(0)
})

const seriesInputSchema = z.object({
  ipId: z.number().int().positive('请选择所属 IP'),
  name: z.string().trim().min(1, '请输入款型名称').max(60, '款型名称最多 60 个字符'),
  partnerName: z.string().trim().max(60, '合作方最多 60 个字符').nullable().optional(),
  releaseDate: z.string().trim().max(20, '发售日期过长').nullable().optional(),
  sortOrder: sortOrderSchema.default(0)
})

const characterInputSchema = z.object({
  ipId: z.number().int().positive('请选择所属 IP'),
  name: z.string().trim().min(1, '请输入角色名称').max(40, '角色名称最多 40 个字符'),
  version: z.string().trim().max(20, '版本最多 20 个字符').default(''),
  sortOrder: sortOrderSchema.default(0)
})

const reorderIdsSchema = z.object({
  ids: z.array(z.number().int().positive('无效的 ID')).min(1, '请提供排序列表')
})

const categoryReorderNodeSchema = z.object({
  id: z.number().int().positive('无效的 ID'),
  parentId: z.number().int().positive('无效的上级品类').nullable()
})

const categoryReorderSchema = z.object({
  ids: z.array(z.number().int().positive('无效的 ID')).min(1, '请提供排序列表').optional(),
  nodes: z.array(categoryReorderNodeSchema).min(1, '请提供排序列表').optional()
})

const nowIso = () => new Date().toISOString()

function generateCode(prefix: string, exists: (code: string) => boolean) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const code = `${prefix}-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`
    if (!exists(code)) return code
  }
  throw new Error('无法生成唯一编码，请重试')
}

function getCategory(id: number) {
  return db
    .select({
      id: categories.id,
      parentId: categories.parentId,
      name: categories.name,
      code: categories.code,
      sortOrder: categories.sortOrder,
      isActive: categories.isActive
    })
    .from(categories)
    .where(eq(categories.id, id))
    .get()
}

function getSeries(id: number) {
  return db.select().from(series).where(eq(series.id, id)).get()
}

function getTheme(id: number) {
  return db.select().from(themes).where(eq(themes.id, id)).get()
}

/** 校验品类上级：只能挂到一级品类下，最多两级 */
function resolveCategoryParentId(parentId: number | null | undefined, selfId?: number) {
  if (parentId == null) return null
  if (selfId != null && parentId === selfId) throw badRequest('品类不能作为自己的上级')
  const parent = db.select().from(categories).where(eq(categories.id, parentId)).get()
  if (!parent) throw badRequest('上级品类不存在')
  if (parent.parentId != null) throw badRequest('品类最多支持两级，请选择一级品类作为上级')
  if (selfId != null) {
    const child = db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.parentId, selfId))
      .get()
    if (child) throw badRequest('该品类下还有子品类，不能再设置上级品类')
  }
  return parentId
}

function getCharacter(id: number) {
  return db
    .select({
      id: characters.id,
      ipId: characters.ipId,
      name: characters.name,
      version: characters.version,
      sortOrder: characters.sortOrder
    })
    .from(characters)
    .where(eq(characters.id, id))
    .get()
}

function ensureIpsExists(ipId: number) {
  const row = db.select({ id: ips.id }).from(ips).where(eq(ips.id, ipId)).get()
  if (!row) throw badRequest('所属 IP 不存在')
}

function normalizeOptional(value: string | null | undefined) {
  const text = value?.trim() ?? ''
  return text || null
}

/**
 * 品类 / 系列 / 角色字典维护接口。
 * 这些字典都只做逻辑上的“增改删”；仍被商品引用的条目不能删除，避免破坏库存关联。
 */
export async function masterDataRoutes(app: FastifyInstance) {
  /* --------------------------------- 品类 --------------------------------- */

  app.post(
    '/api/categories',
    { preHandler: requirePermission('master-data:add') },
    async (request, reply) => {
    const input = categoryInputSchema.parse(request.body)
    const duplicate = db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.name, input.name))
      .get()
    if (duplicate) throw badRequest(`品类「${input.name}」已经存在`)
    const parentId = resolveCategoryParentId(input.parentId)

    const code = generateCode('custom-category', (value) => {
      return !!db.select({ id: categories.id }).from(categories).where(eq(categories.code, value)).get()
    })
    const inserted = db
      .insert(categories)
      .values({
        parentId,
        name: input.name,
        code,
        sortOrder: input.sortOrder,
        isActive: 1,
        createdAt: nowIso()
      })
      .returning({ id: categories.id })
      .get()
    writeOperationLog(request, {
      module: 'master-data',
      action: 'create',
      targetType: 'category',
      targetId: inserted.id,
      targetName: input.name,
      summary: `新增品类「${input.name}」`,
      detail: { name: input.name, parentId, sortOrder: input.sortOrder }
    })
    return ok(reply, getCategory(inserted.id), '品类已新增')
    }
  )

  app.put(
    '/api/categories/reorder',
    { preHandler: requirePermission('master-data:edit') },
    async (request, reply) => {
      const input = categoryReorderSchema.parse(request.body)
      const existingRows = db.select().from(categories).all()
      const existingIds = existingRows.map((row) => row.id)
      const existingIdSet = new Set(existingIds)

      if (input.nodes) {
        const nodes = input.nodes
        const nodeIds = nodes.map((node) => node.id)
        if (new Set(nodeIds).size !== nodeIds.length) throw badRequest('品类顺序中存在重复项')
        if (nodeIds.length !== existingIds.length || nodeIds.some((id) => !existingIdSet.has(id))) {
          throw badRequest('品类列表已发生变化，请刷新后重试')
        }
        const nodeById = new Map(nodes.map((node) => [node.id, node]))
        const childIds = new Set(
          nodes.filter((node) => node.parentId != null).map((node) => node.id)
        )
        for (const node of nodes) {
          if (node.parentId == null) continue
          if (node.parentId === node.id) throw badRequest('品类不能作为自己的上级')
          const parent = nodeById.get(node.parentId)
          if (!parent) throw badRequest('上级品类不存在')
          if (parent.parentId != null) throw badRequest('品类最多支持两级，不能挂到二级品类下')
          if (childIds.has(node.id)) throw badRequest('带有子品类的分组不能移动到其他分组下')
        }
        db.transaction((tx) => {
          nodes.forEach((node, index) => {
            tx.update(categories)
              .set({ parentId: node.parentId, sortOrder: index + 1 })
              .where(eq(categories.id, node.id))
              .run()
          })
        })
        writeOperationLog(request, {
          module: 'master-data',
          action: 'reorder',
          targetType: 'category',
          summary: '调整品类排序与分组',
          detail: { nodes }
        })
        return ok(
          reply,
          db.select().from(categories).orderBy(categories.sortOrder, categories.id).all(),
          '品类排序已保存'
        )
      }

      const ids = input.ids!
      if (new Set(ids).size !== ids.length) throw badRequest('品类顺序中存在重复项')
      if (ids.length !== existingIds.length || ids.some((id) => !existingIdSet.has(id))) {
        throw badRequest('品类列表已发生变化，请刷新后重试')
      }

      db.transaction((tx) => {
        ids.forEach((id, index) => {
          tx.update(categories)
            .set({ sortOrder: index + 1 })
            .where(eq(categories.id, id))
            .run()
        })
      })
      writeOperationLog(request, {
        module: 'master-data',
        action: 'reorder',
        targetType: 'category',
        summary: '调整品类排序',
        detail: { ids }
      })
      return ok(
        reply,
        db.select().from(categories).orderBy(categories.sortOrder, categories.id).all(),
        '品类排序已保存'
      )
    }
  )

  app.put(
    '/api/categories/:id',
    { preHandler: requirePermission('master-data:edit') },
    async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params)
    const input = categoryInputSchema.parse(request.body)
    const existing = getCategory(id)
    if (!existing) throw notFound('品类不存在或已被删除')
    const duplicate = db
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.name, input.name), ne(categories.id, id)))
      .get()
    if (duplicate) throw badRequest(`品类「${input.name}」已经存在`)
    const parentId =
      input.parentId === undefined ? existing.parentId : resolveCategoryParentId(input.parentId, id)

    db.update(categories)
      .set({ name: input.name, parentId, sortOrder: input.sortOrder })
      .where(eq(categories.id, id))
      .run()
    writeOperationLog(request, {
      module: 'master-data',
      action: 'update',
      targetType: 'category',
      targetId: id,
      targetName: input.name,
      summary: `编辑品类「${existing.name}」${existing.name !== input.name ? ` → 「${input.name}」` : ''}`,
      detail: {
        before: existing,
        after: { ...existing, name: input.name, parentId, sortOrder: input.sortOrder }
      }
    })
    return ok(reply, getCategory(id), '品类已保存')
    }
  )

  app.delete(
    '/api/categories/:id',
    { preHandler: requirePermission('master-data:delete') },
    async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params)
    const existing = getCategory(id)
    if (!existing) throw notFound('品类不存在或已被删除')
    const children = db
      .select({ id: categories.id, name: categories.name })
      .from(categories)
      .where(eq(categories.parentId, id))
      .all()
    const used = db
      .select({ id: inventoryItems.id })
      .from(inventoryItems)
      .where(eq(inventoryItems.categoryId, id))
      .get()
    if (used) throw badRequest('该品类正在被商品使用，不能删除')

    sqlite.transaction(() => {
      // 删除一级分组时保留其下的二级品类，改为未分组的一级品类
      if (children.length > 0) {
        db.update(categories)
          .set({ parentId: null })
          .where(eq(categories.parentId, id))
          .run()
      }
      db.delete(categories).where(eq(categories.id, id)).run()
    })()
    writeOperationLog(request, {
      module: 'master-data',
      action: 'delete',
      targetType: 'category',
      targetId: id,
      targetName: existing.name,
      summary: `删除品类「${existing.name}」${
        children.length > 0 ? `，${children.length} 个子品类已转为未分组` : ''
      }`,
      detail: {
        name: existing.name,
        code: existing.code,
        detachedChildren: children.map((child) => child.name)
      }
    })
    return ok(
      reply,
      null,
      children.length > 0
        ? `品类已删除，${children.length} 个子品类已转为未分组`
        : '品类已删除'
    )
    }
  )

  /* --------------------------------- 系列 --------------------------------- */

  app.post(
    '/api/series',
    { preHandler: requirePermission('master-data:add') },
    async (request, reply) => {
    const input = seriesInputSchema.parse(request.body)
    ensureIpsExists(input.ipId)
    const duplicate = db
      .select({ id: series.id })
      .from(series)
      .where(and(eq(series.ipId, input.ipId), eq(series.name, input.name)))
      .get()
    if (duplicate) throw badRequest(`该 IP 下已经存在款型「${input.name}」`)

    const code = generateCode('custom-series', (value) => {
      return !!db.select({ id: series.id }).from(series).where(eq(series.code, value)).get()
    })
    const inserted = db
      .insert(series)
      .values({
        ipId: input.ipId,
        name: input.name,
        code,
        partnerName: normalizeOptional(input.partnerName),
        releaseDate: normalizeOptional(input.releaseDate),
        sortOrder: input.sortOrder,
        isActive: 1,
        createdAt: nowIso()
      })
      .returning({ id: series.id })
      .get()
    writeOperationLog(request, {
      module: 'master-data',
      action: 'create',
      targetType: 'series',
      targetId: inserted.id,
      targetName: input.name,
      summary: `新增款型「${input.name}」`,
      detail: {
        name: input.name,
        ipId: input.ipId,
        partnerName: normalizeOptional(input.partnerName),
        releaseDate: normalizeOptional(input.releaseDate)
      }
    })
    return ok(reply, getSeries(inserted.id), '款型已新增')
    }
  )

  app.put(
    '/api/series/reorder',
    { preHandler: requirePermission('master-data:edit') },
    async (request, reply) => {
      const { ids } = reorderIdsSchema.parse(request.body)
      if (new Set(ids).size !== ids.length) throw badRequest('款型顺序中存在重复项')

      const existingIds = db
        .select({ id: series.id })
        .from(series)
        .all()
        .map((row) => row.id)
      const existingIdSet = new Set(existingIds)
      if (ids.length !== existingIds.length || ids.some((id) => !existingIdSet.has(id))) {
        throw badRequest('款型列表已发生变化，请刷新后重试')
      }

      db.transaction((tx) => {
        ids.forEach((id, index) => {
          tx.update(series)
            .set({ sortOrder: index + 1 })
            .where(eq(series.id, id))
            .run()
        })
      })
      writeOperationLog(request, {
        module: 'master-data',
        action: 'reorder',
        targetType: 'series',
        summary: '调整款型排序',
        detail: { ids }
      })
      return ok(
        reply,
        db.select().from(series).orderBy(series.sortOrder, series.id).all(),
        '款型排序已保存'
      )
    }
  )

  app.put(
    '/api/series/:id',
    { preHandler: requirePermission('master-data:edit') },
    async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params)
    const input = seriesInputSchema.parse(request.body)
    const existing = getSeries(id)
    if (!existing) throw notFound('款型不存在或已被删除')
    ensureIpsExists(input.ipId)
    const duplicate = db
      .select({ id: series.id })
      .from(series)
      .where(
        and(eq(series.ipId, input.ipId), eq(series.name, input.name), ne(series.id, id))
      )
      .get()
    if (duplicate) throw badRequest(`该 IP 下已经存在款型「${input.name}」`)
    if (input.ipId !== existing.ipId) {
      const used = db
        .select({ id: inventoryItems.id })
        .from(inventoryItems)
        .where(eq(inventoryItems.seriesId, id))
        .get()
      if (used) throw badRequest('该款型正在被商品使用，不能修改所属 IP')
    }

    db.update(series)
      .set({
        ipId: input.ipId,
        name: input.name,
        partnerName: normalizeOptional(input.partnerName),
        releaseDate: normalizeOptional(input.releaseDate),
        sortOrder: input.sortOrder
      })
      .where(eq(series.id, id))
      .run()
    writeOperationLog(request, {
      module: 'master-data',
      action: 'update',
      targetType: 'series',
      targetId: id,
      targetName: input.name,
      summary: `编辑款型「${existing.name}」${existing.name !== input.name ? ` → 「${input.name}」` : ''}`,
      detail: {
        before: existing,
        after: {
          ...existing,
          ipId: input.ipId,
          name: input.name,
          partnerName: normalizeOptional(input.partnerName),
          releaseDate: normalizeOptional(input.releaseDate),
          sortOrder: input.sortOrder
        }
      }
    })
    return ok(reply, getSeries(id), '款型已保存')
    }
  )

  app.delete(
    '/api/series/:id',
    { preHandler: requirePermission('master-data:delete') },
    async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params)
    const existing = getSeries(id)
    if (!existing) throw notFound('款型不存在或已被删除')
    const used = db
      .select({ id: inventoryItems.id })
      .from(inventoryItems)
      .where(eq(inventoryItems.seriesId, id))
      .get()
    if (used) throw badRequest('该款型正在被商品使用，不能删除')

    db.delete(series).where(eq(series.id, id)).run()
    writeOperationLog(request, {
      module: 'master-data',
      action: 'delete',
      targetType: 'series',
      targetId: id,
      targetName: existing.name,
      summary: `删除款型「${existing.name}」`,
      detail: { name: existing.name, code: existing.code, ipId: existing.ipId }
    })
    return ok(reply, null, '款型已删除')
    }
  )

  /* --------------------------------- 主题 --------------------------------- */

  app.post(
    '/api/themes',
    { preHandler: requirePermission('master-data:add') },
    async (request, reply) => {
      const input = themeInputSchema.parse(request.body)
      ensureIpsExists(input.ipId)
      const duplicate = db
        .select({ id: themes.id })
        .from(themes)
        .where(and(eq(themes.ipId, input.ipId), eq(themes.name, input.name)))
        .get()
      if (duplicate) throw badRequest(`该 IP 下已经存在主题「${input.name}」`)

      const code = generateCode('custom-theme', (value) => {
        return !!db.select({ id: themes.id }).from(themes).where(eq(themes.code, value)).get()
      })
      const inserted = db
        .insert(themes)
        .values({
          ipId: input.ipId,
          name: input.name,
          code,
          sortOrder: input.sortOrder,
          isActive: 1,
          createdAt: nowIso()
        })
        .returning({ id: themes.id })
        .get()
      writeOperationLog(request, {
        module: 'master-data',
        action: 'create',
        targetType: 'theme',
        targetId: inserted.id,
        targetName: input.name,
        summary: `新增主题「${input.name}」`,
        detail: { name: input.name, ipId: input.ipId }
      })
      return ok(reply, getTheme(inserted.id), '主题已新增')
    }
  )

  app.put(
    '/api/themes/reorder',
    { preHandler: requirePermission('master-data:edit') },
    async (request, reply) => {
      const { ids } = reorderIdsSchema.parse(request.body)
      if (new Set(ids).size !== ids.length) throw badRequest('主题顺序中存在重复项')
      const existingIds = db
        .select({ id: themes.id })
        .from(themes)
        .all()
        .map((row) => row.id)
      const existingIdSet = new Set(existingIds)
      if (ids.length !== existingIds.length || ids.some((id) => !existingIdSet.has(id))) {
        throw badRequest('主题列表已发生变化，请刷新后重试')
      }
      db.transaction((tx) => {
        ids.forEach((id, index) => {
          tx.update(themes)
            .set({ sortOrder: index + 1 })
            .where(eq(themes.id, id))
            .run()
        })
      })
      writeOperationLog(request, {
        module: 'master-data',
        action: 'reorder',
        targetType: 'theme',
        summary: '调整主题排序',
        detail: { ids }
      })
      return ok(
        reply,
        db.select().from(themes).orderBy(themes.sortOrder, themes.id).all(),
        '主题排序已保存'
      )
    }
  )

  app.put(
    '/api/themes/:id',
    { preHandler: requirePermission('master-data:edit') },
    async (request, reply) => {
      const { id } = idParamsSchema.parse(request.params)
      const input = themeInputSchema.parse(request.body)
      const existing = getTheme(id)
      if (!existing) throw notFound('主题不存在或已被删除')
      ensureIpsExists(input.ipId)
      const duplicate = db
        .select({ id: themes.id })
        .from(themes)
        .where(and(eq(themes.ipId, input.ipId), eq(themes.name, input.name), ne(themes.id, id)))
        .get()
      if (duplicate) throw badRequest(`该 IP 下已经存在主题「${input.name}」`)
      if (input.ipId !== existing.ipId) {
        const used = db
          .select({ id: inventoryItems.id })
          .from(inventoryItems)
          .where(eq(inventoryItems.themeId, id))
          .get()
        if (used) throw badRequest('该主题正在被商品使用，不能修改所属 IP')
      }
      db.update(themes)
        .set({ ipId: input.ipId, name: input.name, sortOrder: input.sortOrder })
        .where(eq(themes.id, id))
        .run()
      writeOperationLog(request, {
        module: 'master-data',
        action: 'update',
        targetType: 'theme',
        targetId: id,
        targetName: input.name,
        summary: `编辑主题「${existing.name}」${existing.name !== input.name ? ` → 「${input.name}」` : ''}`,
        detail: { before: existing, after: { ...existing, ipId: input.ipId, name: input.name, sortOrder: input.sortOrder } }
      })
      return ok(reply, getTheme(id), '主题已保存')
    }
  )

  app.delete(
    '/api/themes/:id',
    { preHandler: requirePermission('master-data:delete') },
    async (request, reply) => {
      const { id } = idParamsSchema.parse(request.params)
      const existing = getTheme(id)
      if (!existing) throw notFound('主题不存在或已被删除')
      const used = db
        .select({ id: inventoryItems.id })
        .from(inventoryItems)
        .where(eq(inventoryItems.themeId, id))
        .get()
      if (used) throw badRequest('该主题正在被商品使用，不能删除')
      db.delete(themes).where(eq(themes.id, id)).run()
      writeOperationLog(request, {
        module: 'master-data',
        action: 'delete',
        targetType: 'theme',
        targetId: id,
        targetName: existing.name,
        summary: `删除主题「${existing.name}」`,
        detail: { name: existing.name, code: existing.code, ipId: existing.ipId }
      })
      return ok(reply, null, '主题已删除')
    }
  )

  /* --------------------------------- 角色 --------------------------------- */

  app.post(
    '/api/characters',
    { preHandler: requirePermission('master-data:add') },
    async (request, reply) => {
    const input = characterInputSchema.parse(request.body)
    ensureIpsExists(input.ipId)
    const duplicate = db
      .select({ id: characters.id })
      .from(characters)
      .where(and(eq(characters.ipId, input.ipId), eq(characters.name, input.name)))
      .get()
    if (duplicate) throw badRequest(`该 IP 下已经存在角色「${input.name}」`)

    const inserted = db
      .insert(characters)
      .values({
        ipId: input.ipId,
        name: input.name,
        version: input.version,
        sortOrder: input.sortOrder,
        isActive: 1,
        createdAt: nowIso()
      })
      .returning({ id: characters.id })
      .get()
    writeOperationLog(request, {
      module: 'master-data',
      action: 'create',
      targetType: 'character',
      targetId: inserted.id,
      targetName: input.name,
      summary: `新增角色「${input.name}」`,
      detail: { name: input.name, ipId: input.ipId, version: input.version }
    })
    return ok(reply, getCharacter(inserted.id), '角色已新增')
    }
  )

  app.put(
    '/api/characters/:id',
    { preHandler: requirePermission('master-data:edit') },
    async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params)
    const input = characterInputSchema.parse(request.body)
    const existing = getCharacter(id)
    if (!existing) throw notFound('角色不存在或已被删除')
    ensureIpsExists(input.ipId)
    const duplicate = db
      .select({ id: characters.id })
      .from(characters)
      .where(
        and(eq(characters.ipId, input.ipId), eq(characters.name, input.name), ne(characters.id, id))
      )
      .get()
    if (duplicate) throw badRequest(`该 IP 下已经存在角色「${input.name}」`)
    if (input.ipId !== existing.ipId) {
      const linked = db
        .select({ id: inventoryItemCharacters.characterId })
        .from(inventoryItemCharacters)
        .where(eq(inventoryItemCharacters.characterId, id))
        .get()
      if (linked) throw badRequest('该角色正在被商品使用，不能修改所属 IP')
    }

    db.update(characters)
      .set({
        ipId: input.ipId,
        name: input.name,
        version: input.version,
        sortOrder: input.sortOrder
      })
      .where(eq(characters.id, id))
      .run()
    writeOperationLog(request, {
      module: 'master-data',
      action: 'update',
      targetType: 'character',
      targetId: id,
      targetName: input.name,
      summary: `编辑角色「${existing.name}」${existing.name !== input.name ? ` → 「${input.name}」` : ''}`,
      detail: {
        before: existing,
        after: {
          ...existing,
          ipId: input.ipId,
          name: input.name,
          version: input.version,
          sortOrder: input.sortOrder
        }
      }
    })
    return ok(reply, getCharacter(id), '角色已保存')
    }
  )

  app.delete(
    '/api/characters/:id',
    { preHandler: requirePermission('master-data:delete') },
    async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params)
    const existing = getCharacter(id)
    if (!existing) throw notFound('角色不存在或已被删除')
    const linked = db
      .select({ id: inventoryItemCharacters.characterId })
      .from(inventoryItemCharacters)
      .where(eq(inventoryItemCharacters.characterId, id))
      .get()
    if (linked) throw badRequest('该角色正在被商品使用，不能删除')

    db.delete(characters).where(eq(characters.id, id)).run()
    writeOperationLog(request, {
      module: 'master-data',
      action: 'delete',
      targetType: 'character',
      targetId: id,
      targetName: existing.name,
      summary: `删除角色「${existing.name}」`,
      detail: { name: existing.name, ipId: existing.ipId, version: existing.version }
    })
    return ok(reply, null, '角色已删除')
    }
  )
}
