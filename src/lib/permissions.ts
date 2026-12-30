export const BUTTON_PERMISSIONS = [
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

/** 过滤未知权限、去重并按固定顺序返回 */
export function normalizePermissions(input: unknown): ButtonPermission[] {
  if (!Array.isArray(input)) return []
  const set = new Set(input.filter(isButtonPermission))
  return BUTTON_PERMISSIONS.filter((permission) => set.has(permission))
}

/** 解析角色权限 JSON；无效内容按无权限处理 */
export function parsePermissionsJson(raw: string | null | undefined): ButtonPermission[] {
  if (!raw) return []
  try {
    return normalizePermissions(JSON.parse(raw))
  } catch {
    return []
  }
}

/** 内置角色默认权限（用于初始化与角色记录丢失时的兜底） */
export const BUILTIN_ROLE_DEFAULTS: Record<string, ButtonPermission[]> = {
  R_SUPER: [...BUTTON_PERMISSIONS],
  R_ADMIN: [...BUTTON_PERMISSIONS],
  R_USER: []
}
