import { eq } from 'drizzle-orm'
import { db } from '../db/index.js'
import { categories, inventoryItems } from '../db/schema.js'

/** 按名称查品类及其所有下级品类 id（最多三级），找不到返回 null */
export function getCategoryDescendantIdsByName(name: string): number[] | null {
  const rows = db
    .select({ id: categories.id, parentId: categories.parentId, name: categories.name })
    .from(categories)
    .all()
  const root = rows.find((row) => row.name === name)
  if (!root) return null
  const ids = new Set<number>([root.id])
  let changed = true
  while (changed) {
    changed = false
    for (const row of rows) {
      if (row.parentId != null && ids.has(row.parentId) && !ids.has(row.id)) {
        ids.add(row.id)
        changed = true
      }
    }
  }
  return [...ids]
}

/** 品类是否可以直接挂商品：叶子品类，或虽然带子品类但自身仍直接挂有商品（如 徽章 / 亚克力立牌） */
export function isCategorySelectable(categoryId: number): boolean {
  const child = db
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.parentId, categoryId))
    .get()
  if (!child) return true
  const used = db
    .select({ id: inventoryItems.id })
    .from(inventoryItems)
    .where(eq(inventoryItems.categoryId, categoryId))
    .get()
  return !!used
}
