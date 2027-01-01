import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

/**
 * 接口级自动化测试：
 * - 每个测试进程使用独立临时 SQLite 数据库和上传目录，不影响本地开发数据
 * - 覆盖权限校验、共享可出售库存扣减/撤销、个人库存隔离与操作日志
 */

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'millet-warehouse-test-'))
process.env.NODE_ENV = 'test'
process.env.DATABASE_PATH = path.join(tempDir, 'test.db')
process.env.UPLOAD_DIR = path.join(tempDir, 'uploads')
process.env.JWT_SECRET = 'test-secret-key-for-api-tests'
process.env.CORS_ORIGIN = ''

const { buildApp } = await import('../src/app.js')
const { closeDatabase } = await import('../src/db/index.js')

const app = await buildApp()

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE'

interface ApiResponse<T = any> {
  code: number
  msg: string
  data: T
}

interface ApiResult<T = any> {
  status: number
  body: ApiResponse<T>
}

async function api<T = any>(
  method: Method,
  url: string,
  options: { token?: string; body?: unknown } = {}
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = {}
  if (options.token) headers.Authorization = options.token
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  const response = await app.inject({
    method,
    url,
    headers,
    payload: options.body === undefined ? undefined : JSON.stringify(options.body)
  })
  let body: ApiResponse<T>
  try {
    body = response.json() as ApiResponse<T>
  } catch {
    body = { code: response.statusCode, msg: response.body, data: null as T }
  }
  return { status: response.statusCode, body }
}

async function login(userName: string, password: string): Promise<string> {
  const result = await api<{ token: string }>('POST', '/api/auth/login', {
    body: { userName, password }
  })
  assert.equal(result.status, 200, `登录失败：${result.body.msg}`)
  return result.body.data.token
}

const PASSWORD = 'test123456'
let adminToken = ''
let editorToken = ''
let sellerToken = ''
let staffBToken = ''
let baseItemId = 0

async function createItem(name: string, stock: number) {
  const result = await api('POST', '/api/inventory', {
    token: adminToken,
    body: {
      ip: '鸣潮',
      category: '徽章',
      role: name,
      price: 12,
      stock,
      status: 'on_sale',
      note: name
    }
  })
  assert.equal(result.status, 200, `创建商品失败：${result.body.msg}`)
  return result.body.data as { id: number; stock: number }
}

before(async () => {
  await app.ready()
  adminToken = await login('admin', '123456')

  const editorRole = await api('POST', '/api/roles', {
    token: adminToken,
    body: {
      name: '测试库存编辑',
      code: 'R_TEST_EDITOR',
      description: '只有库存菜单和编辑权限',
      menus: ['menu:inventory'],
      permissions: ['inventory:edit']
    }
  })
  assert.equal(editorRole.status, 200, editorRole.body.msg)

  const sellerRole = await api('POST', '/api/roles', {
    token: adminToken,
    body: {
      name: '测试库存售出',
      code: 'R_TEST_SELLER',
      description: '只有库存菜单、我的库存菜单和售出权限',
      menus: ['menu:inventory', 'menu:collection'],
      permissions: ['inventory:sell']
    }
  })
  assert.equal(sellerRole.status, 200, sellerRole.body.msg)

  for (const [username, displayName, role] of [
    ['test_editor', '测试编辑', 'R_TEST_EDITOR'],
    ['test_seller', '测试售出', 'R_TEST_SELLER'],
    ['test_staff_b', '测试销售B', 'R_ADMIN']
  ] as const) {
    const created = await api('POST', '/api/users', {
      token: adminToken,
      body: { displayName, username, password: PASSWORD, role }
    })
    assert.equal(created.status, 200, created.body.msg)
  }

  editorToken = await login('test_editor', PASSWORD)
  sellerToken = await login('test_seller', PASSWORD)
  staffBToken = await login('test_staff_b', PASSWORD)

  const baseItem = await createItem('权限测试商品', 5)
  baseItemId = baseItem.id
})

after(async () => {
  await app.close()
  closeDatabase()
  fs.rmSync(tempDir, { recursive: true, force: true })
})

test('权限：菜单权限与库存按钮权限按角色隔离校验', async () => {
  const adminInfo = await api('GET', '/api/user/info', { token: adminToken })
  assert.equal(adminInfo.status, 200)
  assert.ok(adminInfo.body.data.menus.includes('menu:collection'))
  for (const permission of [
    'inventory:sell',
    'inventory:edit',
    'inventory:remove',
    'sales:edit',
    'merch:add'
  ]) {
    assert.ok(adminInfo.body.data.buttons.includes(permission), `管理员缺少权限 ${permission}`)
  }

  const editorInfo = await api('GET', '/api/user/info', { token: editorToken })
  assert.equal(editorInfo.status, 200)
  assert.deepEqual(editorInfo.body.data.menus, ['menu:inventory'])
  assert.deepEqual(editorInfo.body.data.buttons, ['inventory:edit'])

  // 有 menu:inventory 和 inventory:edit：可以查看库存并快捷入库
  assert.equal((await api('GET', '/api/inventory?current=1&size=1', { token: editorToken })).status, 200)
  const beforeStock = await api('GET', `/api/inventory/${baseItemId}`, { token: editorToken })
  assert.equal(beforeStock.status, 200)
  const stockIn = await api('POST', `/api/inventory/${baseItemId}/stock-in`, {
    token: editorToken,
    body: { quantity: 2 }
  })
  assert.equal(stockIn.status, 200, stockIn.body.msg)
  assert.equal(stockIn.body.data.stock, beforeStock.body.data.stock + 2)

  // 编辑角色没有售出 / 移除 / 新增周边 / 我的库存 / 用户管理权限
  assert.equal(
    (
      await api('POST', '/api/sales', {
        token: editorToken,
        body: { inventoryItemId: baseItemId, quantity: 1, unitPrice: 10 }
      })
    ).status,
    403
  )
  assert.equal((await api('DELETE', `/api/inventory/${baseItemId}`, { token: editorToken })).status, 403)
  assert.equal(
    (
      await api('POST', '/api/inventory', {
        token: editorToken,
        body: {
          ip: '鸣潮',
          category: '徽章',
          role: '',
          price: 10,
          stock: 1,
          status: 'on_sale',
          note: ''
        }
      })
    ).status,
    403
  )
  assert.equal((await api('GET', '/api/collection', { token: editorToken })).status, 403)
  assert.equal((await api('GET', '/api/users', { token: editorToken })).status, 403)

  // 售出角色拥有 menu:collection 和 inventory:sell，但没有库存编辑/移除权限
  assert.equal((await api('GET', '/api/collection', { token: sellerToken })).status, 200)
  assert.equal(
    (
      await api('POST', `/api/inventory/${baseItemId}/stock-in`, {
        token: sellerToken,
        body: { quantity: 1 }
      })
    ).status,
    403
  )
  assert.equal((await api('DELETE', `/api/inventory/${baseItemId}`, { token: sellerToken })).status, 403)
  assert.equal(
    (
      await api('POST', '/api/inventory', {
        token: sellerToken,
        body: {
          ip: '鸣潮',
          category: '徽章',
          role: '',
          price: 10,
          stock: 1,
          status: 'on_sale',
          note: ''
        }
      })
    ).status,
    403
  )
})

test('共享可出售库存：跨账号可见、售出扣减、撤销恢复与权限校验', async () => {
  const item = await createItem('共享售出测试商品', 4)

  // 另一个账号能看到同一份可出售库存
  const seenByB = await api('GET', `/api/inventory/${item.id}`, { token: staffBToken })
  assert.equal(seenByB.status, 200)
  assert.equal(seenByB.body.data.stock, 4)

  // B 售出 1 件
  const sale = await api('POST', '/api/sales', {
    token: staffBToken,
    body: {
      inventoryItemId: item.id,
      quantity: 1,
      unitPrice: 30,
      channel: '闲鱼',
      buyer: '测试买家',
      note: '共享库存自动化测试',
      soldAt: new Date().toISOString()
    }
  })
  assert.equal(sale.status, 200, sale.body.msg)
  assert.equal(sale.body.data.sellerName, '测试销售B')
  assert.equal(sale.body.data.sellerUsername, 'test_staff_b')
  const saleId = sale.body.data.id as number

  // 管理员也能看到扣减后的共享库存
  const afterSale = await api('GET', `/api/inventory/${item.id}`, { token: adminToken })
  assert.equal(afterSale.body.data.stock, 3)

  // 销售记录与统计是公共的，并带有销售人
  const salesList = await api('GET', '/api/sales?current=1&size=100', { token: adminToken })
  assert.equal(salesList.status, 200)
  const saleRow = salesList.body.data.items.find((row: any) => row.id === saleId)
  assert.ok(saleRow, '管理员应能看到销售记录')
  assert.equal(saleRow.sellerUsername, 'test_staff_b')
  const stats = await api('GET', '/api/sales/stats', { token: adminToken })
  assert.equal(stats.body.data.totalRecords, 1)
  assert.equal(stats.body.data.totalRevenue, 30)
  assert.equal(stats.body.data.recent[0].id, saleId)

  // 只有 inventory:sell 的账号不能撤销售出
  const sellerUndo = await api('DELETE', `/api/sales/${saleId}`, { token: sellerToken })
  assert.equal(sellerUndo.status, 403)

  // 有 sales:edit 的管理员撤销后恢复共享库存
  const undo = await api('DELETE', `/api/sales/${saleId}`, { token: adminToken })
  assert.equal(undo.status, 200, undo.body.msg)
  assert.equal((await api('GET', `/api/inventory/${item.id}`, { token: adminToken })).body.data.stock, 4)
  const statsAfterUndo = await api('GET', '/api/sales/stats', { token: adminToken })
  assert.equal(statsAfterUndo.body.data.totalRecords, 0)
  assert.equal(statsAfterUndo.body.data.totalRevenue, 0)

  // 只有 inventory:sell 的账号可以记录售出，但不能撤销
  const sellerSale = await api('POST', '/api/sales', {
    token: sellerToken,
    body: { inventoryItemId: item.id, quantity: 1, unitPrice: 25 }
  })
  assert.equal(sellerSale.status, 200, sellerSale.body.msg)
  assert.equal((await api('GET', `/api/inventory/${item.id}`, { token: adminToken })).body.data.stock, 3)
  assert.equal((await api('DELETE', `/api/sales/${sellerSale.body.data.id}`, { token: sellerToken })).status, 403)
  assert.equal(
    (await api('DELETE', `/api/sales/${sellerSale.body.data.id}`, { token: adminToken })).status,
    200
  )
  assert.equal((await api('GET', `/api/inventory/${item.id}`, { token: adminToken })).body.data.stock, 4)

  // 库存不足时拒绝售出，库存保持不变
  const overSale = await api('POST', '/api/sales', {
    token: adminToken,
    body: { inventoryItemId: item.id, quantity: 5, unitPrice: 10 }
  })
  assert.equal(overSale.status, 400)
  assert.equal((await api('GET', `/api/inventory/${item.id}`, { token: adminToken })).body.data.stock, 4)
})

test('新增周边查重：同 IP/系列/品类/角色/价格拒绝重复', async () => {
  const payload = {
    ip: '鸣潮',
    category: '徽章',
    role: '查重测试角色',
    price: 23,
    stock: 0,
    status: 'on_sale',
    note: '第一次录入'
  }
  const first = await api('POST', '/api/inventory', { token: adminToken, body: payload })
  assert.equal(first.status, 200, first.body.msg)

  const duplicate = await api('POST', '/api/inventory', {
    token: adminToken,
    body: { ...payload, note: '重复录入', stock: 5 }
  })
  assert.equal(duplicate.status, 400)
  assert.ok(duplicate.body.msg.includes('已存在相同的周边档案'))

  // 价格不同、角色不同都不算重复
  assert.equal(
    (await api('POST', '/api/inventory', { token: adminToken, body: { ...payload, price: 24 } })).status,
    200
  )
  assert.equal(
    (await api('POST', '/api/inventory', { token: adminToken, body: { ...payload, role: '查重测试角色B' } })).status,
    200
  )

  // 同系列同品类同角色同价格，款式不同可以并存，名称带款式后缀
  const styled = await api('POST', '/api/inventory', {
    token: adminToken,
    body: { ...payload, style: '第一弹' }
  })
  assert.equal(styled.status, 200, styled.body.msg)
  assert.ok(styled.body.data.name.endsWith('（第一弹）'))
  assert.equal(
    (await api('POST', '/api/inventory', { token: adminToken, body: { ...payload, style: '第一弹' } })).status,
    400
  )
  assert.equal(
    (await api('POST', '/api/inventory', { token: adminToken, body: { ...payload, style: '原版' } })).status,
    200
  )
})

test('批量一键入库：多选商品统一累加库存并校验权限', async () => {
  const itemA = await createItem('批量入库测试商品A', 0)
  const itemB = await createItem('批量入库测试商品B', 2)

  // 售出角色有 inventory:sell 但没有 inventory:edit，不能入库
  const forbidden = await api('POST', '/api/inventory/batch-stock-in', {
    token: sellerToken,
    body: { ids: [itemA.id, itemB.id], quantity: 2 }
  })
  assert.equal(forbidden.status, 403)

  // 有 inventory:edit 的编辑角色可以批量入库
  const res = await api('POST', '/api/inventory/batch-stock-in', {
    token: editorToken,
    body: { ids: [itemA.id, itemB.id], quantity: 3 }
  })
  assert.equal(res.status, 200, res.body.msg)
  assert.equal(res.body.data.length, 2)
  assert.equal((await api('GET', `/api/inventory/${itemA.id}`, { token: adminToken })).body.data.stock, 3)
  assert.equal((await api('GET', `/api/inventory/${itemB.id}`, { token: adminToken })).body.data.stock, 5)

  // 重复 ID 只入库一次
  const dedup = await api('POST', '/api/inventory/batch-stock-in', {
    token: adminToken,
    body: { ids: [itemA.id, itemA.id], quantity: 1 }
  })
  assert.equal(dedup.status, 200, dedup.body.msg)
  assert.equal(dedup.body.data.length, 1)
  assert.equal((await api('GET', `/api/inventory/${itemA.id}`, { token: adminToken })).body.data.stock, 4)

  // 库存货值按品类统计与库存汇总口径一致
  const valueStats = await api('GET', '/api/inventory/value-stats', { token: adminToken })
  assert.equal(valueStats.status, 200)
  assert.ok(valueStats.body.data.totalValue > 0)
  assert.ok(
    valueStats.body.data.byCategory.reduce((sum: number, row: any) => sum + row.value, 0) <=
      valueStats.body.data.totalValue + 0.01
  )
  assert.ok(valueStats.body.data.byCategory.some((row: any) => row.name === '徽章'))
  assert.ok(
    valueStats.body.data.byRole.some((row: any) => row.name === '批量入库测试商品B' && row.value > 0)
  )
  assert.ok(Array.isArray(valueStats.body.data.bySeries) && valueStats.body.data.bySeries.length > 0)
  assert.ok(
    valueStats.body.data.byIp.some((row: any) => row.name === '鸣潮' && row.value > 0)
  )

  // 参数与不存在商品校验
  assert.equal(
    (await api('POST', '/api/inventory/batch-stock-in', { token: adminToken, body: { ids: [], quantity: 1 } })).status,
    400
  )
  assert.equal(
    (await api('POST', '/api/inventory/batch-stock-in', { token: adminToken, body: { ids: [itemA.id], quantity: 0 } })).status,
    400
  )
  assert.equal(
    (await api('POST', '/api/inventory/batch-stock-in', { token: adminToken, body: { ids: [itemA.id, 99999999], quantity: 1 } })).status,
    404
  )
  assert.equal((await api('GET', `/api/inventory/${itemA.id}`, { token: adminToken })).body.data.stock, 4)
})

test('批量修改周边：统一修改品类 / 款型 / 主题并支持清空与权限校验', async () => {
  const itemA = await createItem('批量修改测试商品A', 1)
  const itemB = await createItem('批量修改测试商品B', 1)
  const ipsRes = await api('GET', '/api/ips', { token: adminToken })
  const ip = ipsRes.body.data.find((row: any) => row.name === '鸣潮')
  const seriesRes = await api('POST', '/api/series', {
    token: adminToken,
    body: { ipId: ip.id, name: '批量修改测试款型', sortOrder: 99 }
  })
  assert.equal(seriesRes.status, 200, seriesRes.body.msg)
  const themeRes = await api('POST', '/api/themes', {
    token: adminToken,
    body: { ipId: ip.id, name: '批量修改测试主题', sortOrder: 99 }
  })
  assert.equal(themeRes.status, 200, themeRes.body.msg)
  const categoryRes = await api('POST', '/api/categories', {
    token: adminToken,
    body: { name: '批量修改测试品类', parentId: null, sortOrder: 99 }
  })
  assert.equal(categoryRes.status, 200, categoryRes.body.msg)
  const categoryName = '批量修改测试品类'

  // 没有 merch:edit 权限不能批量修改
  assert.equal(
    (
      await api('POST', '/api/merch/batch-update', {
        token: sellerToken,
        body: { ids: [itemA.id], category: categoryName }
      })
    ).status,
    403
  )

  // 至少修改一项；不存在商品返回 404；一级分组不能作为商品品类
  assert.equal(
    (
      await api('POST', '/api/merch/batch-update', {
        token: adminToken,
        body: { ids: [itemA.id, itemB.id] }
      })
    ).status,
    400
  )
  assert.equal(
    (
      await api('POST', '/api/merch/batch-update', {
        token: adminToken,
        body: { ids: [itemA.id, 99999999], category: categoryName }
      })
    ).status,
    404
  )
  assert.equal(
    (
      await api('POST', '/api/merch/batch-update', {
        token: adminToken,
        body: { ids: [itemA.id], category: '亚克力' }
      })
    ).status,
    400
  )

  // 统一修改品类 / 款型 / 主题，重复 ID 只处理一次
  const res = await api('POST', '/api/merch/batch-update', {
    token: adminToken,
    body: {
      ids: [itemA.id, itemB.id, itemA.id],
      category: categoryName,
      seriesId: seriesRes.body.data.id,
      themeId: themeRes.body.data.id
    }
  })
  assert.equal(res.status, 200, res.body.msg)
  assert.equal(res.body.data.length, 2)
  for (const item of res.body.data) {
    assert.equal(item.category, categoryName)
    assert.equal(item.seriesId, seriesRes.body.data.id)
    assert.equal(item.themeId, themeRes.body.data.id)
  }
  const updatedA = await api('GET', `/api/inventory/${itemA.id}`, { token: adminToken })
  assert.equal(updatedA.body.data.series, '批量修改测试款型')
  assert.equal(updatedA.body.data.theme, '批量修改测试主题')
  assert.ok(updatedA.body.data.name.includes(`批量修改测试主题 · ${categoryName}`))

  // 只传 null 可清空款型 / 主题；未传的品类保持不变
  const clearedRes = await api('POST', '/api/merch/batch-update', {
    token: adminToken,
    body: { ids: [itemA.id, itemB.id], seriesId: null, themeId: null }
  })
  assert.equal(clearedRes.status, 200, clearedRes.body.msg)
  const clearedA = await api('GET', `/api/inventory/${itemA.id}`, { token: adminToken })
  assert.equal(clearedA.body.data.category, categoryName)
  assert.equal(clearedA.body.data.seriesId, null)
  assert.equal(clearedA.body.data.themeId, null)
  assert.equal(clearedA.body.data.series, null)
  assert.equal(clearedA.body.data.theme, null)
})

test('商品名称：支持自定义名称、留空恢复自动生成并可被关键词搜索', async () => {
  const created = await api('POST', '/api/inventory', {
    token: adminToken,
    body: {
      ip: '鸣潮',
      category: '徽章',
      role: '命名测试角色',
      price: 15,
      stock: 0,
      status: 'on_sale',
      note: '',
      customName: '我的自定义周边'
    }
  })
  assert.equal(created.status, 200, created.body.msg)
  const id = created.body.data.id
  assert.equal(created.body.data.name, '我的自定义周边')
  assert.equal(created.body.data.customName, '我的自定义周边')

  const basePayload = {
    ip: '鸣潮',
    category: '徽章',
    role: '命名测试角色',
    price: 15,
    stock: 0,
    status: 'on_sale',
    note: ''
  }

  // 搜索自定义名称能命中
  const customSearch = await api(
    'GET',
    `/api/merch?current=1&size=50&keyword=${encodeURIComponent('自定义周边')}`,
    { token: adminToken }
  )
  assert.ok(customSearch.body.data.items.some((row: any) => row.id === id))

  // 清空自定义名称后恢复自动生成，按角色也能搜到
  const cleared = await api('PUT', `/api/inventory/${id}`, {
    token: adminToken,
    body: { ...basePayload, customName: '' }
  })
  assert.equal(cleared.status, 200, cleared.body.msg)
  assert.equal(cleared.body.data.customName, '')
  assert.ok(cleared.body.data.name.includes('徽章'))
  assert.ok(cleared.body.data.name.includes('命名测试角色'))
  const roleSearch = await api(
    'GET',
    `/api/merch?current=1&size=50&keyword=${encodeURIComponent('命名测试角色')}`,
    { token: adminToken }
  )
  assert.ok(roleSearch.body.data.items.some((row: any) => row.id === id))

  // 同时有主题和款型时，自动名称优先使用主题
  const ipsRes = await api('GET', '/api/ips', { token: adminToken })
  const ip = ipsRes.body.data.find((row: any) => row.name === '鸣潮')
  const seriesRes = await api('POST', '/api/series', {
    token: adminToken,
    body: { ipId: ip.id, name: '命名测试款型', sortOrder: 98 }
  })
  assert.equal(seriesRes.status, 200, seriesRes.body.msg)
  const themeRes = await api('POST', '/api/themes', {
    token: adminToken,
    body: { ipId: ip.id, name: '命名测试主题', sortOrder: 98 }
  })
  assert.equal(themeRes.status, 200, themeRes.body.msg)

  const withBoth = await api('PUT', `/api/inventory/${id}`, {
    token: adminToken,
    body: {
      ...basePayload,
      customName: '',
      seriesId: seriesRes.body.data.id,
      themeId: themeRes.body.data.id
    }
  })
  assert.equal(withBoth.status, 200, withBoth.body.msg)
  assert.equal(withBoth.body.data.name, '命名测试主题 · 徽章 · 命名测试角色')

  const onlySeries = await api('PUT', `/api/inventory/${id}`, {
    token: adminToken,
    body: {
      ...basePayload,
      customName: '',
      seriesId: seriesRes.body.data.id,
      themeId: null
    }
  })
  assert.equal(onlySeries.status, 200, onlySeries.body.msg)
  assert.equal(onlySeries.body.data.name, '命名测试款型 · 徽章 · 命名测试角色')
})

test('批量添加收藏：多选商品统一数量和备注，已存在时累加', async () => {
  const itemA = await createItem('批量收藏测试商品A', 0)
  const itemB = await createItem('批量收藏测试商品B', 0)

  // 没有 menu:collection 的角色不能批量添加收藏
  assert.equal(
    (
      await api('POST', '/api/collection/batch', {
        token: editorToken,
        body: { ids: [itemA.id, itemB.id], quantity: 1, note: '' }
      })
    ).status,
    403
  )

  const res = await api('POST', '/api/collection/batch', {
    token: staffBToken,
    body: { ids: [itemA.id, itemB.id, itemA.id], quantity: 2, note: '批量备注' }
  })
  assert.equal(res.status, 200, res.body.msg)
  assert.equal(res.body.data.length, 2)
  assert.equal(res.body.data[0].quantity, 2)
  assert.equal(res.body.data[0].note, '批量备注')

  const list = await api('GET', '/api/collection?current=1&size=100', { token: staffBToken })
  const rowA = list.body.data.items.find((row: any) => row.inventoryItemId === itemA.id)
  const rowB = list.body.data.items.find((row: any) => row.inventoryItemId === itemB.id)
  assert.equal(rowA.quantity, 2)
  assert.equal(rowB.quantity, 2)
  assert.equal(rowB.note, '批量备注')

  // 再次批量添加时累加数量，空备注保留原备注
  const again = await api('POST', '/api/collection/batch', {
    token: staffBToken,
    body: { ids: [itemA.id], quantity: 3, note: '' }
  })
  assert.equal(again.status, 200, again.body.msg)
  assert.equal(again.body.data[0].quantity, 5)
  assert.equal(again.body.data[0].note, '批量备注')

  assert.equal(
    (await api('POST', '/api/collection/batch', { token: staffBToken, body: { ids: [], quantity: 1 } }))
      .status,
    400
  )
  assert.equal(
    (
      await api('POST', '/api/collection/batch', {
        token: staffBToken,
        body: { ids: [itemA.id, 99999999], quantity: 1 }
      })
    ).status,
    404
  )

  // 已有收藏数量映射
  const quantities = await api('GET', '/api/collection/quantities', { token: staffBToken })
  assert.equal(quantities.status, 200)
  const qtyA = quantities.body.data.find((row: any) => row.inventoryItemId === itemA.id)
  const qtyB = quantities.body.data.find((row: any) => row.inventoryItemId === itemB.id)
  assert.equal(qtyA.quantity, 5)
  assert.equal(qtyB.quantity, 2)

  // 个人库存货值统计按品类汇总
  const stats = await api('GET', '/api/collection/value-stats', { token: staffBToken })
  assert.equal(stats.status, 200)
  assert.equal(stats.body.data.totalValue, (5 + 2) * 12)
  const categoryStat = stats.body.data.byCategory.find((row: any) => row.name === '徽章')
  assert.equal(categoryStat.value, (5 + 2) * 12)
  assert.equal(categoryStat.quantity, 7)
  assert.equal(categoryStat.skuCount, 2)
  assert.ok(
    stats.body.data.byRole.some(
      (row: any) => row.name === '批量收藏测试商品A' && row.value === 5 * 12
    )
  )
  const seriesStat = stats.body.data.bySeries.find((row: any) => row.name === '未分类款型')
  assert.equal(seriesStat.value, (5 + 2) * 12)
  assert.equal(seriesStat.quantity, 7)
  const themeStat = stats.body.data.byTheme.find((row: any) => row.name === '未分类主题')
  assert.equal(themeStat.value, (5 + 2) * 12)
  assert.equal(themeStat.quantity, 7)
  const ipStat = stats.body.data.byIp.find((row: any) => row.name === '鸣潮')
  assert.equal(ipStat.value, (5 + 2) * 12)

  // 批量修改备注
  assert.equal(
    (
      await api('PUT', '/api/collection/batch-note', {
        token: editorToken,
        body: { ids: [itemA.id], note: '无权' }
      })
    ).status,
    403
  )
  const noteRes = await api('PUT', '/api/collection/batch-note', {
    token: staffBToken,
    body: { ids: [itemA.id, itemB.id], note: '统一备注' }
  })
  assert.equal(noteRes.status, 200, noteRes.body.msg)
  assert.equal(noteRes.body.data.length, 2)
  assert.ok(noteRes.body.data.every((row: any) => row.note === '统一备注'))
  const afterNote = await api('GET', '/api/collection?current=1&size=100', { token: staffBToken })
  assert.ok(afterNote.body.data.items.every((row: any) => row.note === '统一备注'))

  // 批量移除收藏，不影响共享库存
  assert.equal(
    (await api('POST', '/api/collection/batch-remove', { token: editorToken, body: { ids: [itemA.id] } }))
      .status,
    403
  )
  const removeRes = await api('POST', '/api/collection/batch-remove', {
    token: staffBToken,
    body: { ids: [itemA.id, itemB.id] }
  })
  assert.equal(removeRes.status, 200, removeRes.body.msg)
  const afterRemove = await api('GET', '/api/collection?current=1&size=100', { token: staffBToken })
  assert.equal(afterRemove.body.data.total, 0)
  assert.equal(
    (await api('GET', `/api/inventory/${itemA.id}`, { token: adminToken })).body.data.stock,
    0
  )
})

test('个人库存：账号隔离、重复加入累加、编辑移除互不影响', async () => {
  const item = await createItem('个人库存隔离测试商品', 3)
  const stockBefore = (await api('GET', `/api/inventory/${item.id}`, { token: adminToken })).body
    .data.stock

  // 管理员加入收藏，重复加入应累加数量且保留原备注
  const addAdmin = await api('POST', '/api/collection', {
    token: adminToken,
    body: { inventoryItemId: item.id, quantity: 2, note: 'A 的收藏' }
  })
  assert.equal(addAdmin.status, 200, addAdmin.body.msg)
  assert.equal(addAdmin.body.data.quantity, 2)
  const addAgain = await api('POST', '/api/collection', {
    token: adminToken,
    body: { inventoryItemId: item.id, quantity: 1, note: '' }
  })
  assert.equal(addAgain.status, 200, addAgain.body.msg)
  assert.equal(addAgain.body.data.quantity, 3)
  assert.equal(addAgain.body.data.note, 'A 的收藏')

  // B 看不到管理员的个人库存
  const listB = await api('GET', '/api/collection?current=1&size=10', { token: staffBToken })
  assert.equal(listB.status, 200)
  assert.equal(listB.body.data.summary.totalSku, 0)
  assert.equal(listB.body.data.summary.totalQuantity, 0)
  assert.equal(listB.body.data.summary.totalValue, 0)

  // B 加入同一商品，数量独立
  const addB = await api('POST', '/api/collection', {
    token: staffBToken,
    body: { inventoryItemId: item.id, quantity: 5, note: 'B 的收藏' }
  })
  assert.equal(addB.status, 200, addB.body.msg)
  assert.equal(addB.body.data.quantity, 5)

  const listAdmin = await api('GET', '/api/collection?current=1&size=10', { token: adminToken })
  const adminRow = listAdmin.body.data.items.find((row: any) => row.inventoryItemId === item.id)
  assert.equal(adminRow.quantity, 3)
  assert.equal(adminRow.note, 'A 的收藏')
  const listB2 = await api('GET', '/api/collection?current=1&size=10', { token: staffBToken })
  assert.equal(listB2.body.data.summary.totalQuantity, 5)
  assert.equal(listB2.body.data.summary.totalValue, 5 * 12)
  assert.equal(listAdmin.body.data.summary.totalValue, 3 * 12)

  // B 编辑自己的收藏不影响管理员
  const editB = await api('PUT', `/api/collection/${item.id}`, {
    token: staffBToken,
    body: { quantity: 4, note: 'B 改备注' }
  })
  assert.equal(editB.status, 200, editB.body.msg)
  assert.equal(editB.body.data.quantity, 4)
  const listAdmin2 = await api('GET', '/api/collection?current=1&size=10', { token: adminToken })
  const adminRow2 = listAdmin2.body.data.items.find((row: any) => row.inventoryItemId === item.id)
  assert.equal(adminRow2.quantity, 3)
  assert.equal(adminRow2.note, 'A 的收藏')

  // B 移除自己的收藏，管理员仍保留；重复移除返回不存在
  assert.equal((await api('DELETE', `/api/collection/${item.id}`, { token: staffBToken })).status, 200)
  const listB3 = await api('GET', '/api/collection?current=1&size=10', { token: staffBToken })
  assert.equal(listB3.body.data.summary.totalQuantity, 0)
  assert.equal(listB3.body.data.summary.totalValue, 0)
  const listAdmin3 = await api('GET', '/api/collection?current=1&size=10', { token: adminToken })
  assert.equal(
    listAdmin3.body.data.items.find((row: any) => row.inventoryItemId === item.id).quantity,
    3
  )
  assert.equal((await api('DELETE', `/api/collection/${item.id}`, { token: staffBToken })).status, 404)

  // 没有 menu:collection 的角色不能访问或修改个人库存
  assert.equal((await api('GET', '/api/collection', { token: editorToken })).status, 403)
  assert.equal(
    (
      await api('POST', '/api/collection', {
        token: editorToken,
        body: { inventoryItemId: item.id, quantity: 1 }
      })
    ).status,
    403
  )

  // 个人库存操作不会改变共享可出售库存，也不会产生销售记录
  const stockAfter = (await api('GET', `/api/inventory/${item.id}`, { token: adminToken })).body
    .data.stock
  assert.equal(stockAfter, stockBefore)
  const stats = await api('GET', '/api/sales/stats', { token: adminToken })
  assert.equal(stats.body.data.totalRecords, 0)
})

test('操作日志：记录共享库存售出/撤销与个人库存变更', async () => {
  const logs = await api('GET', '/api/logs?current=1&size=100', { token: adminToken })
  assert.equal(logs.status, 200)
  const items = logs.body.data.items as Array<{ module: string; action: string; detail: unknown }>
  assert.ok(items.some((log) => log.module === 'sales' && log.action === 'sale'))
  assert.ok(items.some((log) => log.module === 'sales' && log.action === 'cancel_sale'))
  assert.ok(items.some((log) => log.module === 'collection' && log.action === 'create'))
  assert.ok(items.some((log) => log.module === 'collection' && log.action === 'update'))
  assert.ok(items.some((log) => log.module === 'collection' && log.action === 'delete'))

  const collectionUpdate = items.find(
    (log) => log.module === 'collection' && log.action === 'update'
  )
  assert.ok(collectionUpdate && typeof collectionUpdate.detail === 'object')

  // 没有操作日志菜单权限的角色不能查询日志
  assert.equal((await api('GET', '/api/logs', { token: editorToken })).status, 403)
})
