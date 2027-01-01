import { eq, inArray } from 'drizzle-orm'
import { db } from '../db/index.js'
import { characters, inventoryItemCharacters } from '../db/schema.js'

export interface InventoryDisplaySource {
  category: string
  series: string | null
  theme?: string | null
  style?: string | null
  customName?: string | null
}

/**
 * 商品展示名称的唯一生成入口（库存管理 / 周边管理 / 收藏 / 销售记录共用）：
 * 自定义名称优先；否则有主题用主题、没有主题用款型；最后拼「品类 · 角色（款式）」。
 */
export function buildInventoryDisplayName(
  source: InventoryDisplaySource & { role: string }
): string {
  const customName = (source.customName ?? '').trim()
  if (customName) return customName
  const theme = (source.theme ?? '').trim()
  const lead = theme || source.series
  const parts = [lead, source.category, source.role].filter(Boolean)
  const style = (source.style ?? '').trim()
  return `${parts.join(' · ')}${style ? `（${style}）` : ''}`
}

/** 批量读取商品的角色名称列表，保持商品内的角色关联顺序 */
export function getInventoryRoleMap(itemIds: number[]): Map<number, string[]> {
  const map = new Map<number, string[]>()
  if (itemIds.length === 0) return map
  const links = db
    .select({
      itemId: inventoryItemCharacters.inventoryItemId,
      name: characters.name
    })
    .from(inventoryItemCharacters)
    .innerJoin(characters, eq(inventoryItemCharacters.characterId, characters.id))
    .where(inArray(inventoryItemCharacters.inventoryItemId, itemIds))
    .orderBy(inventoryItemCharacters.inventoryItemId, inventoryItemCharacters.sortOrder)
    .all()
  for (const link of links) {
    const list = map.get(link.itemId) ?? []
    list.push(link.name)
    map.set(link.itemId, list)
  }
  return map
}

/** 给列表行统一补齐 role 文本和展示 name */
export function attachInventoryDisplay<T extends InventoryDisplaySource>(
  rows: T[],
  getId: (row: T) => number
): Array<T & { role: string; name: string }> {
  const roleMap = getInventoryRoleMap([...new Set(rows.map(getId))])
  return rows.map((row) => {
    const role = (roleMap.get(getId(row)) ?? []).join(' / ')
    return {
      ...row,
      role,
      name: buildInventoryDisplayName({ ...row, role })
    }
  })
}
