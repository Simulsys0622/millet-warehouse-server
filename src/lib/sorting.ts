import { asc, desc, sql, type SQL } from 'drizzle-orm'
import {
  categories,
  characters,
  inventoryItemCharacters,
  inventoryItems,
  inventorySaleStocks,
  personalCollectionStocks,
  themes as themesTable
} from '../db/schema.js'

/**
 * 全站商品排序统一入口。
 * 规则说明与新增排序字段的步骤见 docs/sorting.md，路由里不要再单独拼 orderBy。
 */

export type SortOrder = 'asc' | 'desc'
export type InventorySortField = 'category' | 'theme' | 'price' | 'stock' | 'status'
export type CollectionSortField = 'category' | 'theme' | 'quantity'

/**
 * 商品所在的基础品类：如果当前品类是某个「仍直接挂商品」的品类的下级（即款型层级），
 * 排序时归回父品类分组，保证同一个基础品类下的商品仍按原本的款型/品类逻辑排列。
 */
function getBaseCategoryIdSql(): SQL {
  return sql`coalesce((
    select p.id
    from categories p
    where p.id = ${categories.parentId}
      and exists (
        select 1 from inventory_items x where x.category_id = p.id
      )
    limit 1
  ), ${categories.id})`
}

/**
 * 基础品类排序：按基础品类的维护顺序展示；reverse=true 时反向展示。
 * 约定：表格「降序」（默认）对应后台维护顺序，「升序」对应反向。
 */
function getBaseCategoryOrderBy(reverse: boolean): SQL[] {
  const direction = reverse ? desc : asc
  const baseId = getBaseCategoryIdSql()
  return [
    direction(sql<number>`(select b.sort_order from categories b where b.id = ${baseId})`),
    direction(sql<string>`(select b.name from categories b where b.id = ${baseId})`)
  ]
}

/**
 * 同一基础品类内的细分排序：具体款型（下级品类）在前，基础品类自身直接挂的商品在后；
 * 款型之间按维护顺序排列。
 */
function getLeafCategoryOrderBy(): SQL[] {
  const baseId = getBaseCategoryIdSql()
  return [
    sql<number>`case when ${categories.id} = ${baseId} then 1 else 0 end`,
    asc(categories.sortOrder),
    asc(categories.id)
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
 * 商品列表统一兜底顺序：基础品类（维护顺序）→ 角色（版本倒序）→ 款型/细分品类 → 商品 ID 倒序。
 * 所有按数值/状态等字段排序时，值相同的商品都用这套顺序兜底。
 */
export function getProductTieBreaker(): SQL[] {
  return [
    ...getBaseCategoryOrderBy(false),
    ...getCharacterOrderBy(),
    ...getLeafCategoryOrderBy(),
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
      ...getBaseCategoryOrderBy(reverse),
      ...getCharacterOrderBy(),
      ...getLeafCategoryOrderBy(),
      desc(inventoryItems.id)
    ]
  }
  if (sortBy === 'theme') {
    return [
      ...getThemeFieldOrderBy(reverse),
      ...getCharacterOrderBy(),
      ...getBaseCategoryOrderBy(false),
      ...getLeafCategoryOrderBy(),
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
      ...getBaseCategoryOrderBy(reverse),
      ...getCharacterOrderBy(),
      ...getLeafCategoryOrderBy(),
      desc(personalCollectionStocks.inventoryItemId)
    ]
  }
  if (sortBy === 'theme') {
    return [
      ...getThemeFieldOrderBy(reverse),
      ...getCharacterOrderBy(),
      ...getBaseCategoryOrderBy(false),
      ...getLeafCategoryOrderBy(),
      desc(personalCollectionStocks.inventoryItemId)
    ]
  }
  const quantityDirection = query.sortOrder === 'asc' ? asc : desc
  return [
    quantityDirection(personalCollectionStocks.quantity),
    ...getBaseCategoryOrderBy(false),
    ...getCharacterOrderBy(),
    ...getLeafCategoryOrderBy(),
    desc(personalCollectionStocks.inventoryItemId)
  ]
}
