import { asc, desc, sql, type SQL } from 'drizzle-orm'
import {
  categories,
  characters,
  inventoryItemCharacters,
  inventoryItems,
  inventorySaleStocks,
  personalCollectionStocks,
  series as seriesTable,
  themes as themesTable
} from '../db/schema.js'

/**
 * 全站商品排序统一入口。
 * 规则说明与新增排序字段的步骤见 docs/sorting.md，路由里不要再单独拼 orderBy。
 */

export type SortOrder = 'asc' | 'desc'
export type InventorySortField = 'category' | 'series' | 'theme' | 'price' | 'stock' | 'status'
export type CollectionSortField = 'category' | 'series' | 'theme' | 'quantity'

/**
 * 品类排序：按后台维护的 sort_order 顺序展示；reverse=true 时反向展示。
 * 约定：表格「降序」（默认）对应后台维护顺序，「升序」对应反向。
 */
function getCategoryOrderBy(reverse: boolean): SQL[] {
  const direction = reverse ? desc : asc
  return [direction(categories.sortOrder), direction(categories.name)]
}

/**
 * 系列排序：按后台维护的 sort_order 升序排列，无系列的商品始终排在最后。
 */
export function getSeriesOrderBy(): SQL[] {
  return [
    sql<number>`case when ${seriesTable.id} is null then 1 else 0 end`,
    asc(seriesTable.sortOrder),
    asc(seriesTable.id)
  ]
}

/**
 * 按款型字段排序：无款型始终最后；降序（默认）按后台维护顺序，升序反向。
 */
function getSeriesFieldOrderBy(reverse: boolean): SQL[] {
  const direction = reverse ? desc : asc
  return [
    sql<number>`case when ${seriesTable.id} is null then 1 else 0 end`,
    direction(seriesTable.sortOrder),
    direction(seriesTable.id)
  ]
}

/**
 * 按主题字段排序：无主题始终最后；降序（默认）按后台维护顺序，升序反向。
 */
function getThemeFieldOrderBy(reverse: boolean): SQL[] {
  const direction = reverse ? desc : asc
  return [
    sql<number>`case when ${themesTable.id} is null then 1 else 0 end`,
    direction(themesTable.sortOrder),
    direction(themesTable.id)
  ]
}

/**
 * 角色排序（任何主排序字段下都保持一致）：
 * 按角色实装版本倒序（characters.sort_order 降序，同分按角色 id 降序），
 * 多角色商品按其中版本最靠后的角色定位；没有关联角色的商品为 NULL，排在最后。
 */
export function getCharacterOrderBy(): SQL[] {
  const latestSortOrder = sql<number>`(
    select c.sort_order
    from inventory_item_characters ic
    inner join characters c on c.id = ic.character_id
    where ic.inventory_item_id = inventory_items.id
    order by c.sort_order desc, c.id desc
    limit 1
  )`
  const latestCharacterId = sql<number>`(
    select c.id
    from inventory_item_characters ic
    inner join characters c on c.id = ic.character_id
    where ic.inventory_item_id = inventory_items.id
    order by c.sort_order desc, c.id desc
    limit 1
  )`
  return [desc(latestSortOrder), desc(latestCharacterId)]
}

/**
 * 商品列表统一兜底顺序：品类（维护顺序）→ 角色（版本倒序）→ 系列（维护顺序）→ 商品 ID 倒序。
 * 所有按数值/状态等字段排序时，值相同的商品都用这套顺序兜底。
 */
export function getProductTieBreaker(): SQL[] {
  return [
    ...getCategoryOrderBy(false),
    ...getCharacterOrderBy(),
    ...getSeriesOrderBy(),
    desc(inventoryItems.id)
  ]
}

/** 周边档案 / 周边管理的固定顺序：与商品统一兜底顺序一致 */
export function getArchiveOrderBy(): SQL[] {
  return getProductTieBreaker()
}

/** 库存管理（共享可出售库存）排序 */
export function getInventoryOrderBy(query: {
  sortBy?: InventorySortField
  sortOrder?: SortOrder
}): SQL[] {
  const sortBy = query.sortBy ?? 'category'
  const direction = query.sortOrder === 'asc' ? asc : desc
  const reverse = query.sortOrder === 'asc'
  if (sortBy === 'category') {
    return [
      ...getCategoryOrderBy(reverse),
      ...getCharacterOrderBy(),
      ...getSeriesOrderBy(),
      desc(inventoryItems.id)
    ]
  }
  if (sortBy === 'series') {
    return [
      ...getSeriesFieldOrderBy(reverse),
      ...getCharacterOrderBy(),
      ...getCategoryOrderBy(false),
      desc(inventoryItems.id)
    ]
  }
  if (sortBy === 'theme') {
    return [
      ...getThemeFieldOrderBy(reverse),
      ...getCharacterOrderBy(),
      ...getCategoryOrderBy(false),
      ...getSeriesOrderBy(),
      desc(inventoryItems.id)
    ]
  }
  const sortColumns = {
    price: inventoryItems.price,
    stock: sql<number>`coalesce(${inventorySaleStocks.stock}, 0)`,
    status: inventoryItems.status
  }
  return [direction(sortColumns[sortBy]), ...getProductTieBreaker()]
}

/** 我的库存（个人收藏）排序 */
export function getCollectionOrderBy(query: {
  sortBy?: CollectionSortField
  sortOrder?: SortOrder
}): SQL[] {
  const sortBy = query.sortBy
  if (!sortBy) {
    return [desc(personalCollectionStocks.updatedAt), desc(personalCollectionStocks.inventoryItemId)]
  }
  const reverse = query.sortOrder === 'asc'
  if (sortBy === 'category') {
    return [
      ...getCategoryOrderBy(reverse),
      ...getCharacterOrderBy(),
      ...getSeriesOrderBy(),
      desc(personalCollectionStocks.inventoryItemId)
    ]
  }
  if (sortBy === 'series') {
    return [
      ...getSeriesFieldOrderBy(reverse),
      ...getCharacterOrderBy(),
      ...getCategoryOrderBy(false),
      desc(personalCollectionStocks.inventoryItemId)
    ]
  }
  if (sortBy === 'theme') {
    return [
      ...getThemeFieldOrderBy(reverse),
      ...getCharacterOrderBy(),
      ...getCategoryOrderBy(false),
      ...getSeriesOrderBy(),
      desc(personalCollectionStocks.inventoryItemId)
    ]
  }
  const quantityDirection = query.sortOrder === 'asc' ? asc : desc
  return [
    quantityDirection(personalCollectionStocks.quantity),
    ...getCategoryOrderBy(false),
    ...getCharacterOrderBy(),
    ...getSeriesOrderBy(),
    desc(personalCollectionStocks.inventoryItemId)
  ]
}
