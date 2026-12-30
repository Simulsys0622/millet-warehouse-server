export const BUTTON_PERMISSIONS = [
  'inventory:sell',
  'inventory:edit',
  'inventory:remove',
  'sales:edit',
  'merch:add',
  'merch:edit',
  'merch:delete',
  'master-data:add',
  'master-data:edit',
  'master-data:delete'
] as const

export type ButtonPermission = (typeof BUTTON_PERMISSIONS)[number]

export function isButtonPermission(value: unknown): value is ButtonPermission {
  return typeof value === 'string' && (BUTTON_PERMISSIONS as readonly string[]).includes(value)
}

/** 过滤未知操作权限、去重并按固定顺序返回 */
export function normalizePermissions(input: unknown): ButtonPermission[] {
  if (!Array.isArray(input)) return []
  const set = new Set(input.filter(isButtonPermission))
  return BUTTON_PERMISSIONS.filter((permission) => set.has(permission))
}

/** 解析角色操作权限 JSON；无效内容按无权限处理 */
export function parsePermissionsJson(raw: string | null | undefined): ButtonPermission[] {
  if (!raw) return []
  try {
    return normalizePermissions(JSON.parse(raw))
  } catch {
    return []
  }
}

/**
 * 旧版权限迁移：以前 merch:edit 同时控制库存操作和销售操作，
 * 拆分后给已有 merch:edit 的角色自动补上 inventory:edit、sales:edit，保持原有能力。
 */
export function migrateLegacyPermissions(raw: string | null | undefined): ButtonPermission[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const keys = normalizePermissions(parsed)
    if (keys.includes('merch:edit')) {
      const set = new Set<ButtonPermission>([...keys, 'inventory:edit', 'sales:edit'])
      return BUTTON_PERMISSIONS.filter((permission) => set.has(permission))
    }
    return keys
  } catch {
    return []
  }
}

/**
 * 库存管理按钮权限拆分的一次性迁移：
 * - 原先 inventory:edit 同时允许编辑、快速入库和移除，已有角色补上 inventory:remove
 * - 原先 sales:edit 同时允许库存管理里的「售出」按钮，已有角色补上 inventory:sell
 * 迁移只在首次升级时执行，之后管理员在角色管理里取消勾选不会被覆盖。
 */
export function migrateInventoryButtonPermissions(raw: string | null | undefined): ButtonPermission[] {
  const keys = new Set(parsePermissionsJson(raw))
  if (keys.has('inventory:edit')) keys.add('inventory:remove')
  if (keys.has('sales:edit')) keys.add('inventory:sell')
  return BUTTON_PERMISSIONS.filter((permission) => keys.has(permission))
}

/** 菜单栏权限：控制角色能看到和进入哪些页面 */
export const MENU_PERMISSIONS = [
  'menu:workbench',
  'menu:inventory',
  'menu:collection',
  'menu:merch',
  'menu:master-data',
  'menu:sales',
  'menu:users',
  'menu:roles',
  'menu:logs'
] as const

export type MenuPermission = (typeof MENU_PERMISSIONS)[number]

export function isMenuPermission(value: unknown): value is MenuPermission {
  return typeof value === 'string' && (MENU_PERMISSIONS as readonly string[]).includes(value)
}

export function normalizeMenus(input: unknown): MenuPermission[] {
  if (!Array.isArray(input)) return []
  const set = new Set(input.filter(isMenuPermission))
  return MENU_PERMISSIONS.filter((menu) => set.has(menu))
}

export function parseMenusJson(raw: string | null | undefined): MenuPermission[] {
  if (!raw) return []
  try {
    return normalizeMenus(JSON.parse(raw))
  } catch {
    return []
  }
}

const BUSINESS_MENUS: MenuPermission[] = [
  'menu:workbench',
  'menu:inventory',
  'menu:collection',
  'menu:merch',
  'menu:master-data',
  'menu:sales'
]

/** 内置角色默认菜单权限 */
export const BUILTIN_ROLE_DEFAULT_MENUS: Record<string, MenuPermission[]> = {
  R_SUPER: [...MENU_PERMISSIONS],
  R_ADMIN: [...MENU_PERMISSIONS],
  R_USER: BUSINESS_MENUS
}

/** 内置角色默认操作权限（用于初始化与角色记录丢失时的兜底） */
export const BUILTIN_ROLE_DEFAULTS: Record<string, ButtonPermission[]> = {
  R_SUPER: [...BUTTON_PERMISSIONS],
  R_ADMIN: [...BUTTON_PERMISSIONS],
  R_USER: []
}
