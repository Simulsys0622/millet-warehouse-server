/** 将查询参数中的逗号分隔多选值拆成去重数组 */
export function parseListParam(value?: string | null): string[] {
  if (!value) return []
  return Array.from(
    new Set(
      value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
    )
  )
}
