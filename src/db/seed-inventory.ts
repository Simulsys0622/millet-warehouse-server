/**
 * 库存示例数据：《鸣潮》16 款官方周边，与 uploads/merch 中的图片一一对应
 * ip / category / series 为名称（入库时分别映射到 ips / categories / series 表）
 * role 为角色名称字符串（入库时拆分写入 characters 与 inventory_item_characters）
 * imageUrl 指向服务器静态图片目录 /images/merch/，由 Nginx 托管
 * series 为空字符串表示该周边未归入任何系列
 */
export interface SeedInventoryItem {
  id: string
  sku: string
  ip: string
  category: string
  series: string
  role: string
  imageUrl: string
  price: number
  stock: number
  status: string
  note: string
  createdAt: string
  updatedAt: string
}

/** 图片服务器地址；换域名或改成本机 /api/uploads/merch 时只需要改这里 */
const IMAGE_BASE = 'http://101.200.45.87/images/merch'
const imageUrl = (fileName: string) => `${IMAGE_BASE}/${fileName}`

export const seedInventory: SeedInventoryItem[] = [
  {
    id: 'seed-01',
    sku: 'WW-GK-001',
    ip: '鸣潮',
    category: '工卡',
    series: '',
    role: '莫宁',
    imageUrl: imageUrl('1798132169550-b8a020bf.webp'),
    price: 42,
    stock: 0,
    status: 'on_sale',
    note: '入校凭证系列工卡挂件 · 莫宁款',
    createdAt: '2026-12-20T04:00:00.000Z',
    updatedAt: '2026-12-26T04:00:00.000Z'
  },
  {
    id: 'seed-02',
    sku: 'WW-GK-002',
    ip: '鸣潮',
    category: '工卡',
    series: '',
    role: '千咲',
    imageUrl: imageUrl('1798132620784-789923c4.webp'),
    price: 42,
    stock: 0,
    status: 'on_sale',
    note: '入校凭证系列工卡挂件 · 千咲款',
    createdAt: '2026-12-20T06:00:00.000Z',
    updatedAt: '2026-12-26T03:00:00.000Z'
  },
  {
    id: 'seed-03',
    sku: 'WW-GK-003',
    ip: '鸣潮',
    category: '工卡',
    series: '',
    role: '琳奈',
    imageUrl: imageUrl('1798133948943-ed0d5513.webp'),
    price: 42,
    stock: 0,
    status: 'on_sale',
    note: '入校凭证系列工卡挂件 · 琳奈款',
    createdAt: '2026-12-20T08:00:00.000Z',
    updatedAt: '2026-12-26T02:00:00.000Z'
  },
  {
    id: 'seed-04',
    sku: 'WW-GK-004',
    ip: '鸣潮',
    category: '工卡',
    series: '',
    role: '爱弥斯',
    imageUrl: imageUrl('1798134069623-c9294e1e.webp'),
    price: 42,
    stock: 0,
    status: 'on_sale',
    note: '入校凭证系列工卡挂件 · 爱弥斯款',
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-26T01:00:00.000Z'
  },
  {
    id: 'seed-05',
    sku: 'WW-BJ-001',
    ip: '鸣潮',
    category: '吧唧',
    series: '头像双闪',
    role: '莉莉',
    imageUrl: imageUrl('1798134488167-08842e47.webp'),
    price: 16,
    stock: 0,
    status: 'on_sale',
    note: '共鸣者主题头像双闪徽章 · 莉莉款',
    createdAt: '2026-12-20T12:00:00.000Z',
    updatedAt: '2026-12-26T00:00:00.000Z'
  },
  {
    id: 'seed-06',
    sku: 'WW-BJ-002',
    ip: '鸣潮',
    category: '吧唧',
    series: '鎏金浮影',
    role: '莉莉',
    imageUrl: imageUrl('1798135542414-410bbc5c.webp'),
    price: 16,
    stock: 0,
    status: 'on_sale',
    note: '鎏金浮影系列马口铁徽章 · 莉莉款',
    createdAt: '2026-12-21T02:00:00.000Z',
    updatedAt: '2026-12-25T23:00:00.000Z'
  },
  {
    id: 'seed-07',
    sku: 'WW-LP-001',
    ip: '鸣潮',
    category: '亚克力立牌',
    series: '',
    role: '莉莉',
    imageUrl: imageUrl('1798135874683-c9691272.webp'),
    price: 49,
    stock: 0,
    status: 'on_sale',
    note: '鎏金浮影系列亚克力立牌 · 莉莉款',
    createdAt: '2026-12-21T04:00:00.000Z',
    updatedAt: '2026-12-25T22:00:00.000Z'
  },
  {
    id: 'seed-08',
    sku: 'WW-LP-002',
    ip: '鸣潮',
    category: '亚克力立牌',
    series: '',
    role: '莉莉',
    imageUrl: imageUrl('1798135911759-7733ff5f.webp'),
    price: 69,
    stock: 0,
    status: 'on_sale',
    note: '共鸣者主题场景立绘立牌 · 莉莉款',
    createdAt: '2026-12-21T06:00:00.000Z',
    updatedAt: '2026-12-25T21:00:00.000Z'
  },
  {
    id: 'seed-09',
    sku: 'WW-GJ-001',
    ip: '鸣潮',
    category: '亚克力摆件',
    series: '',
    role: '莉莉',
    imageUrl: imageUrl('1798176852707-eeb8f4bb.webp'),
    price: 45,
    stock: 0,
    status: 'on_sale',
    note: '共鸣者主题头像亚克力摆件 · 莉莉款',
    createdAt: '2026-12-21T08:00:00.000Z',
    updatedAt: '2026-12-25T20:00:00.000Z'
  },
  {
    id: 'seed-10',
    sku: 'WW-GJ-002',
    ip: '鸣潮',
    category: '亚克力摆件',
    series: '',
    role: '秧秧·玄翎',
    imageUrl: imageUrl('1798176983052-7b933a94.webp'),
    price: 45,
    stock: 0,
    status: 'on_sale',
    note: '共鸣者主题头像亚克力摆件 · 秧秧·玄翎款',
    createdAt: '2026-12-21T10:00:00.000Z',
    updatedAt: '2026-12-25T19:00:00.000Z'
  },
  {
    id: 'seed-11',
    sku: 'WW-GJ-003',
    ip: '鸣潮',
    category: '亚克力摆件',
    series: '',
    role: '穗穗',
    imageUrl: imageUrl('1798177566147-8165f16b.webp'),
    price: 45,
    stock: 0,
    status: 'on_sale',
    note: '共鸣者主题头像亚克力摆件 · 穗穗款',
    createdAt: '2026-12-21T12:00:00.000Z',
    updatedAt: '2026-12-25T18:00:00.000Z'
  },
  {
    id: 'seed-12',
    sku: 'WW-GJ-004',
    ip: '鸣潮',
    category: '亚克力摆件',
    series: '',
    role: '达妮娅',
    imageUrl: imageUrl('1798177655473-d4bd2608.webp'),
    price: 38,
    stock: 0,
    status: 'on_sale',
    note: '星海回响主题亚克力摆件 · 达妮娅款',
    createdAt: '2026-12-21T14:00:00.000Z',
    updatedAt: '2026-12-25T17:00:00.000Z'
  },
  {
    id: 'seed-13',
    sku: 'WW-TZ-001',
    ip: '鸣潮',
    category: '套组',
    series: '',
    role: '爱弥斯',
    imageUrl: imageUrl('1798177762674-9c05ee49.webp'),
    price: 239,
    stock: 0,
    status: 'on_sale',
    note: '爱弥斯环宇穹音主题礼盒',
    createdAt: '2026-12-21T16:00:00.000Z',
    updatedAt: '2026-12-25T16:00:00.000Z'
  },
  {
    id: 'seed-14',
    sku: 'WW-BJ-003',
    ip: '鸣潮',
    category: '吧唧',
    series: '玄方万象',
    role: '心',
    imageUrl: imageUrl('1798179729523-0bd18758.webp'),
    price: 16,
    stock: 0,
    status: 'on_sale',
    note: '玄方万象系列马口铁徽章 · 心款',
    createdAt: '2026-12-21T18:00:00.000Z',
    updatedAt: '2026-12-25T15:00:00.000Z'
  },
  {
    id: 'seed-15',
    sku: 'WW-BJ-004',
    ip: '鸣潮',
    category: '吧唧',
    series: '玄方万象',
    role: '锁暝',
    imageUrl: imageUrl('1798179877559-72e6655f.webp'),
    price: 16,
    stock: 0,
    status: 'on_sale',
    note: '玄方万象系列马口铁徽章 · 锁暝款',
    createdAt: '2026-12-21T20:00:00.000Z',
    updatedAt: '2026-12-25T14:00:00.000Z'
  },
  {
    id: 'seed-16',
    sku: 'WW-TZ-002',
    ip: '鸣潮',
    category: '套组',
    series: '',
    role: '穗穗',
    imageUrl: imageUrl('1798180413171-0eb2da60.webp'),
    price: 179,
    stock: 0,
    status: 'on_sale',
    note: '穗穗衔露归秋主题礼盒',
    createdAt: '2026-12-21T22:00:00.000Z',
    updatedAt: '2026-12-25T13:00:00.000Z'
  }
]
