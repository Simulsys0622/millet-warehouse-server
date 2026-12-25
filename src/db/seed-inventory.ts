/**
 * 库存示例数据：目前全部为《鸣潮》周边
 * ip / category / series 为名称（入库时分别映射到 ips / categories / series 表）
 * role 为角色名称字符串（入库时拆分写入 characters 与 inventory_item_characters）
 */
export interface SeedInventoryItem {
  id: string
  sku: string
  ip: string
  category: string
  series: string
  role: string
  price: number
  stock: number
  status: string
  note: string
  createdAt: string
  updatedAt: string
}

export const seedInventory: SeedInventoryItem[] = [
  {
    "id": "seed-01",
    "sku": "WW-BJ-001",
    "ip": "鸣潮",
    "role": "今汐",
    "category": "吧唧",
    "price": 39,
    "stock": 86,
    "status": "on_sale",
    "note": "岁主主题套组，含 3 枚徽章",
    "createdAt": "2026-12-18T16:07:14.002Z",
    "updatedAt": "2026-12-24T10:07:14.002Z",
    "series": "共鸣者主题系列"
  },
  {
    "id": "seed-02",
    "sku": "WW-BJ-002",
    "ip": "鸣潮",
    "role": "守岸人",
    "category": "吧唧",
    "price": 18,
    "stock": 12,
    "status": "on_sale",
    "note": "补货重点，展会前需备足",
    "createdAt": "2026-12-18T22:07:14.002Z",
    "updatedAt": "2026-12-24T09:07:14.002Z",
    "series": "共鸣者主题系列"
  },
  {
    "id": "seed-03",
    "sku": "WW-BJ-003",
    "ip": "鸣潮",
    "role": "椿",
    "category": "吧唧",
    "price": 32,
    "stock": 0,
    "status": "on_sale",
    "note": "限定款，等待下一批到货",
    "createdAt": "2026-12-19T04:07:14.002Z",
    "updatedAt": "2026-12-24T08:07:14.002Z",
    "series": "共鸣者主题系列"
  },
  {
    "id": "seed-04",
    "sku": "WW-BJ-004",
    "ip": "鸣潮",
    "role": "长离",
    "category": "吧唧",
    "price": 28,
    "stock": 33,
    "status": "on_sale",
    "note": "",
    "createdAt": "2026-12-19T10:07:14.002Z",
    "updatedAt": "2026-12-24T07:07:14.002Z",
    "series": "共鸣者主题系列"
  },
  {
    "id": "seed-05",
    "sku": "WW-LP-001",
    "ip": "鸣潮",
    "role": "今汐",
    "category": "亚克力立牌",
    "price": 69,
    "stock": 34,
    "status": "on_sale",
    "note": "含底座，附赠角色卡",
    "createdAt": "2026-12-19T16:07:14.002Z",
    "updatedAt": "2026-12-24T06:07:14.002Z",
    "series": "深空映像"
  },
  {
    "id": "seed-06",
    "sku": "WW-LP-002",
    "ip": "鸣潮",
    "role": "守岸人",
    "category": "亚克力立牌",
    "price": 58,
    "stock": 8,
    "status": "on_sale",
    "note": "",
    "createdAt": "2026-12-19T22:07:14.002Z",
    "updatedAt": "2026-12-24T05:07:14.002Z",
    "series": "深空映像"
  },
  {
    "id": "seed-07",
    "sku": "WW-LP-003",
    "ip": "鸣潮",
    "role": "珂莱塔",
    "category": "亚克力立牌",
    "price": 88,
    "stock": 26,
    "status": "on_sale",
    "note": "",
    "createdAt": "2026-12-20T04:07:14.002Z",
    "updatedAt": "2026-12-24T04:07:14.002Z",
    "series": "深空映像"
  },
  {
    "id": "seed-08",
    "sku": "WW-GJ-001",
    "ip": "鸣潮",
    "role": "椿",
    "category": "亚克力摆件",
    "price": 25,
    "stock": 120,
    "status": "on_sale",
    "note": "人气款，出货快",
    "createdAt": "2026-12-20T10:07:14.002Z",
    "updatedAt": "2026-12-24T03:07:14.002Z",
    "series": "森林之中系列"
  },
  {
    "id": "seed-09",
    "sku": "WW-GJ-002",
    "ip": "鸣潮",
    "role": "洛可可",
    "category": "亚克力摆件",
    "price": 25,
    "stock": 64,
    "status": "on_sale",
    "note": "",
    "createdAt": "2026-12-20T16:07:14.002Z",
    "updatedAt": "2026-12-24T02:07:14.002Z",
    "series": "森林之中系列"
  },
  {
    "id": "seed-10",
    "sku": "WW-GJ-003",
    "ip": "鸣潮",
    "role": "菲比",
    "category": "亚克力摆件",
    "price": 29,
    "stock": 19,
    "status": "on_sale",
    "note": "",
    "createdAt": "2026-12-20T22:07:14.002Z",
    "updatedAt": "2026-12-24T01:07:14.002Z",
    "series": "森林之中系列"
  },
  {
    "id": "seed-11",
    "sku": "WW-SZ-001",
    "ip": "鸣潮",
    "role": "相里要",
    "category": "亚克力摆件",
    "price": 22,
    "stock": 53,
    "status": "on_sale",
    "note": "",
    "createdAt": "2026-12-21T04:07:14.002Z",
    "updatedAt": "2026-12-24T00:07:14.002Z",
    "series": "澄空漫频主题系列"
  },
  {
    "id": "seed-12",
    "sku": "WW-SZ-002",
    "ip": "鸣潮",
    "role": "忌炎",
    "category": "亚克力摆件",
    "price": 22,
    "stock": 14,
    "status": "on_sale",
    "note": "",
    "createdAt": "2026-12-21T10:07:14.002Z",
    "updatedAt": "2026-12-23T23:07:14.002Z",
    "series": "澄空漫频主题系列"
  },
  {
    "id": "seed-13",
    "sku": "WW-SZ-003",
    "ip": "鸣潮",
    "role": "吟霖",
    "category": "亚克力摆件",
    "price": 25,
    "stock": 21,
    "status": "off_shelf",
    "note": "旧版已停售，余量清仓中",
    "createdAt": "2026-12-21T16:07:14.002Z",
    "updatedAt": "2026-12-23T22:07:14.002Z",
    "series": "澄空漫频主题系列"
  },
  {
    "id": "seed-14",
    "sku": "WW-MR-001",
    "ip": "鸣潮",
    "role": "今汐",
    "category": "套组",
    "price": 99,
    "stock": 18,
    "status": "on_sale",
    "note": "",
    "createdAt": "2026-12-21T22:07:14.002Z",
    "updatedAt": "2026-12-23T21:07:14.002Z",
    "series": "森林之中系列"
  },
  {
    "id": "seed-15",
    "sku": "WW-MR-002",
    "ip": "鸣潮",
    "role": "椿",
    "category": "套组",
    "price": 169,
    "stock": 3,
    "status": "on_sale",
    "note": "补货在途",
    "createdAt": "2026-12-22T04:07:14.002Z",
    "updatedAt": "2026-12-23T20:07:14.002Z",
    "series": "森林之中系列"
  },
  {
    "id": "seed-16",
    "sku": "WW-SB-001",
    "ip": "鸣潮",
    "role": "今汐",
    "category": "套组",
    "price": 899,
    "stock": 5,
    "status": "on_sale",
    "note": "原盒未拆封",
    "createdAt": "2026-12-22T10:07:14.002Z",
    "updatedAt": "2026-12-23T19:07:14.002Z",
    "series": "共鸣者主题系列"
  },
  {
    "id": "seed-17",
    "sku": "WW-SB-002",
    "ip": "鸣潮",
    "role": "守岸人",
    "category": "套组",
    "price": 759,
    "stock": 2,
    "status": "on_sale",
    "note": "限定版，库存紧张",
    "createdAt": "2026-12-22T16:07:14.002Z",
    "updatedAt": "2026-12-23T18:07:14.002Z",
    "series": "共鸣者主题系列"
  },
  {
    "id": "seed-18",
    "sku": "WW-SB-003",
    "ip": "鸣潮",
    "role": "卡提希娅",
    "category": "套组",
    "price": 129,
    "stock": 0,
    "status": "on_sale",
    "note": "等待补货",
    "createdAt": "2026-12-22T22:07:14.002Z",
    "updatedAt": "2026-12-23T17:07:14.002Z",
    "series": "共鸣者主题系列"
  },
  {
    "id": "seed-19",
    "sku": "WW-KP-001",
    "ip": "鸣潮",
    "role": "今汐 / 守岸人 / 椿",
    "category": "工卡",
    "price": 15,
    "stock": 210,
    "status": "on_sale",
    "note": "热销盲袋，按盒拆卖",
    "createdAt": "2026-12-23T04:07:14.002Z",
    "updatedAt": "2026-12-23T16:07:14.002Z",
    "series": "于影中启明的决心系列"
  },
  {
    "id": "seed-20",
    "sku": "WW-KP-002",
    "ip": "鸣潮",
    "role": "长离 / 今汐 / 相里要",
    "category": "工卡",
    "price": 168,
    "stock": 14,
    "status": "on_sale",
    "note": "",
    "createdAt": "2026-12-23T10:07:14.002Z",
    "updatedAt": "2026-12-23T15:07:14.002Z",
    "series": "于影中启明的决心系列"
  },
  {
    "id": "seed-21",
    "sku": "WW-WJ-001",
    "ip": "鸣潮",
    "role": "今汐 / 守岸人",
    "category": "套组",
    "price": 36,
    "stock": 47,
    "status": "on_sale",
    "note": "",
    "createdAt": "2026-12-23T16:07:14.002Z",
    "updatedAt": "2026-12-23T14:07:14.002Z",
    "series": "澄空漫频主题系列"
  },
  {
    "id": "seed-22",
    "sku": "WW-WJ-002",
    "ip": "鸣潮",
    "role": "椿 / 洛可可",
    "category": "套组",
    "price": 19,
    "stock": 72,
    "status": "on_sale",
    "note": "",
    "createdAt": "2026-12-23T22:07:14.002Z",
    "updatedAt": "2026-12-23T13:07:14.002Z",
    "series": "澄空漫频主题系列"
  },
  {
    "id": "seed-23",
    "sku": "WW-WJ-003",
    "ip": "鸣潮",
    "role": "今汐 / 长离",
    "category": "套组",
    "price": 22,
    "stock": 38,
    "status": "on_sale",
    "note": "",
    "createdAt": "2026-12-24T04:07:14.002Z",
    "updatedAt": "2026-12-23T12:07:14.002Z",
    "series": "澄空漫频主题系列"
  }
]
