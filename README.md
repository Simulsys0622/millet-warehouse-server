# Millet Warehouse Server

Millet Warehouse 的后端 API —— **Fastify 5 + TypeScript + SQLite（Drizzle ORM）**。

前端仓库：[Simulsys0622/millet-warehouse](https://github.com/Simulsys0622/millet-warehouse)

## 技术栈

| 类别     | 使用                                             |
| -------- | ------------------------------------------------ |
| 运行时   | Node.js ≥ 20.19（推荐 22 LTS）                   |
| Web 框架 | Fastify 5                                        |
| 语言     | TypeScript                                       |
| 数据库   | SQLite（better-sqlite3，WAL 模式）               |
| ORM      | Drizzle ORM                                      |
| 校验     | Zod                                              |
| 登录     | JWT（@fastify/jwt）+ bcrypt 密码哈希             |
| 其他     | @fastify/cors、dotenv                            |

## 快速开始

```bash
pnpm install
# Windows: copy .env.example .env ；macOS/Linux: cp .env.example .env
# 修改 .env 中的 JWT_SECRET（可用 node -e "console.log(require('crypto').randomBytes(32).toString('hex'))" 生成）
pnpm dev
```

启动后：

- API 地址：<http://127.0.0.1:8000>
- 健康检查：`GET http://127.0.0.1:8000/api/health`
- 首次启动会自动创建 `data/millet-warehouse.db`、建立数据表，并写入默认管理员账号、默认 IP 字典和《鸣潮》示例库存。

常用脚本：

```bash
pnpm dev        # tsx watch 启动开发服务
pnpm typecheck  # tsc --noEmit 类型检查
pnpm test       # 接口级自动化测试（使用独立临时数据库）
pnpm build      # 编译到 dist/
pnpm start      # 运行编译后的 dist/index.js
```

## 自动化测试

`pnpm test` 使用 Node 内置测试运行器和 `tsx`，每次运行都会在系统临时目录创建独立的 SQLite 数据库和上传目录，不会读写本地 `data/` 或 `uploads/`。

当前覆盖：

- 菜单权限与库存按钮权限（售出 / 编辑 / 移除）的 200 / 403 校验
- 全店共享可出售库存的跨账号可见、售出扣减、撤销恢复、库存不足拒绝、仅售出权限不可撤销
- 个人库存的账号隔离、重复加入累加、编辑 / 移除互不影响，且不影响共享库存与销售统计
- 操作日志写入与日志接口权限

## 默认账号

| 账号    | 密码   | 角色      | 说明       |
| ------- | ------ | --------- | ---------- |
| `admin` | `123456` | `R_ADMIN` | 仓库管理员 |

登录与用户信息的返回结构按前端 Art Design Pro 模板约定：登录返回 `{ token, refreshToken }`，`/api/user/info` 返回 `{ userId, userName, roles, buttons }`。
`buttons` 现在返回当前角色的按钮权限：`R_SUPER` / `R_ADMIN` 为 `merch:add`、`merch:edit`、`merch:delete`、`master-data:add`、`master-data:edit`、`master-data:delete`；`R_USER` 为空数组。
前端把 token 原样放在 `Authorization` 请求头（不带 `Bearer ` 前缀），后端两种形式都兼容。

> 上线前请修改默认密码。

## API

统一响应结构（与前端 `src/utils/http` 对应）：

```json
{ "code": 200, "msg": "ok", "data": {} }
```

| 方法   | 地址                         | 说明                                   |
| ------ | ---------------------------- | -------------------------------------- |
| GET    | `/api/health`                | 健康检查（无需登录）                   |
| POST   | `/api/auth/login`            | 登录：`{ userName, password }`         |
| POST   | `/api/auth/register`         | 注册：`{ displayName, userName, password }`，默认角色 `R_USER` |
| POST   | `/api/auth/logout`           | 退出（语义接口，前端清 token）         |
| GET    | `/api/user/info`             | 当前用户信息（需登录）                 |
| GET    | `/api/ips`                   | IP / 作品字典（需登录）                |
| GET    | `/api/categories`            | 品类树平铺列表（含 parentId）          |
| GET    | `/api/series`                | 系列 / 主题 / 联动列表                 |
| GET    | `/api/characters`            | 角色字典                               |
| GET    | `/api/reference-data`        | 一次返回 IP / 系列 / 品类 / 角色四本公共字典，并附带品类 / 系列的周边档案数量 |
| POST   | `/api/categories`            | 新增品类                               |
| PUT    | `/api/categories/:id`        | 编辑品类名称 / 排序                    |
| DELETE | `/api/categories/:id`        | 删除品类（被商品引用时拒绝）           |
| POST   | `/api/series`                | 新增系列                               |
| PUT    | `/api/series/:id`            | 编辑系列                               |
| DELETE | `/api/series/:id`            | 删除系列（被商品引用时拒绝）           |
| POST   | `/api/characters`            | 新增角色                               |
| PUT    | `/api/characters/:id`        | 编辑角色                               |
| DELETE | `/api/characters/:id`        | 删除角色（被商品引用时拒绝）           |
| GET    | `/api/inventory`             | 当前账号库存分页列表：`current` / `size` / `keyword` / `ip` / `category` / `series` / `level`，返回 `{ items, total, summary }` |
| GET    | `/api/merch`                 | 周边管理分页列表：`current` / `size` / `keyword` / `ip` / `category` / `series` / `status`，返回 `{ items, total }` |
| GET    | `/api/merch/all`             | 全量共享周边档案（库存管理快速入库 / 售罄统计使用） |
| GET    | `/api/inventory/:id`         | 单个商品                               |
| POST   | `/api/inventory`             | 新增商品（自动生成 SKU、名称）          |
| PUT    | `/api/inventory/:id`         | 修改商品（保留原 SKU，名称随系列/品类/角色变化） |
| POST   | `/api/inventory/:id/stock-in` | 快捷入库：传 `quantity`，库存直接累加 |
| DELETE | `/api/inventory/:id`         | 只移除当前账号的这份库存，不删除周边档案 |
| DELETE | `/api/merch/:id`             | 删除全账号共享的周边档案（所有账号库存记录一起删除） |
| GET    | `/api/uploads/*`             | 后端托管的业务文件（商品图片等静态资源） |
| POST   | `/api/uploads/image`         | 上传商品图片（multipart/form-data，字段名 `file`） |

未登录返回 HTTP 401，参数错误返回 400，不存在返回 404；错误响应同样是 `{ code, msg, data: null }`，`msg` 是可直接展示的中文提示。

## 数据与备份

- 数据库文件：`data/millet-warehouse.db`，SQLite 已开启 `journal_mode=WAL`、`busy_timeout=5000`。
- 当前 8 张业务表：`users`、`ips`、`categories`（`parent_id` 自关联）、`characters`、`series`、`inventory_items`（周边档案）、`inventory_stocks`（账号库存数量）、`inventory_item_characters`（商品-角色多对多）。
- `inventory_items` 是全账号共享的周边档案（公共商品目录，不代表当前账号拥有），通过 `ip_id`、`category_id`、`series_id` 关联字典表；`inventory_stocks` 按 `(user_id, inventory_item_id)` 保存每个账号自己的库存记录，其中 `in_inventory = 1` 表示该商品已加入当前账号库存列表。两个列表接口返回的是两套列表数据：`GET /api/inventory` 默认按当前账号已加入列表且 `stock > 0` 的记录做服务端筛选 / 分页，并附带库存汇总 `summary`；`level=out` 只查当前账号已加入列表、在售且库存为 0 的售罄商品；`outCount` 也只统计这类商品，从没入库过的公共档案不计入售罄。`GET /api/merch` 按筛选条件分页返回共享周边档案，并用 LEFT JOIN 带入当前账号库存用于展示；`GET /api/merch/all` 才返回全量明细。快捷入库只更新当前账号的库存，不会影响其他账号。接口仍返回 `ip` / `category` / `series` / `role` 和 `stock` 字段，兼容前端 `InventoryItem`（价格目前为 REAL 元）。品类 / 系列 / 角色字典仍是公共字典。
- 前端「库存管理」和「快速入库」使用库存列表 / 周边档案列表两套状态；加入当前账号库存列表后库存清零仍保留在列表中用于售罄统计；未加入列表或 `stock = 0` 的商品默认不显示在库存管理里，但仍会出现在「周边管理」和「快速入库」选择器中，方便入库。
- 删除语义：`DELETE /api/inventory/:id` 只删除当前账号自己的 `inventory_stocks` 记录（即从当前账号库存列表移除），周边档案仍保留在「周边管理」；只有「周边管理」调用的 `DELETE /api/merch/:id` 才会删除共享档案，并连同所有账号的库存记录一起删除。
- 权限校验：`POST /api/inventory` 需要 `merch:add`，`PUT /api/inventory/:id` 需要 `merch:edit`，`DELETE /api/merch/:id` 需要 `merch:delete`；资料管理的 `POST /api/categories`、`PUT /api/categories/:id`、`POST /api/series`、`PUT /api/series/:id`、`POST /api/characters`、`PUT /api/characters/:id` 需要 `master-data:add` / `master-data:edit`，对应的 `DELETE` 需要 `master-data:delete`。权限不足返回 HTTP 403；库存移除 / 入库接口不在这六项权限限制范围内。
- `inventory_items` 字段为 `id, ip_id, category_id, series_id, sku, image_url, price, status, note, created_at, updated_at`；`inventory_stocks` 字段为 `user_id, inventory_item_id, stock, in_inventory, updated_at`。数据库不再存 `name`；接口返回的 `name` 由后端动态生成：有关联系列时按「系列 · 品类 · 角色」（例如 `深空映像 · 吧唧 · 千咲`），没有系列时按「品类 · 角色」（例如 `工卡 · 千咲`），角色为空时只用前面部分。`image_url` 是选填的商品图片链接（列表封面），不填时前端使用品类默认图标。
- 商品图片不放前端仓库，统一放在后端 `uploads/merch/` 目录（`uploads/` 根目录可用 `UPLOAD_DIR` 配置）；后端用 `@fastify/static` 把它挂到 `/api/uploads/` 下，例如 `/api/uploads/merch/chisa.webp`。前端新增/编辑周边时选择本地图片（JPG/PNG/WebP/GIF，≤5MB）调用 `POST /api/uploads/image` 上传，接口返回 `{ url }` 自动填入 `imageUrl`；备份时记得把 `uploads/` 一起备份。
- 新增/编辑商品可传 `imageUrl`（以 `http://`、`https://` 或 `/` 开头，最多 500 字符，可为空）；不传时新建为空、更新则保留原值。
- 初始 `ips` 为「鸣潮」「明日方舟」；`categories` 当前为：吧唧（通用徽章品类）、亚克力立牌、亚克力摆件、工卡、套组（均无父类）；`series` 已包含头像双闪、鎏金浮影、深空映像，以及其他示例系列。
- 用户清空 `inventory_items` 后重启后端不会自动重新灌入示例库存；只有全新数据库首次启动时才写入示例数据（重置示例数据功能已移除）。品类 / 系列 / 角色等默认字典同样只在全新库首次启动时写入，之后用户删除的条目不会被重启补回。
- `characters` 已补齐《鸣潮》1.0–4.0 全部实装共鸣者共 63 条（含漂泊者·衍射/湮灭/气动/导电四种形态，字段 `version` 记录实装版本）；启动时会自动补全缺失角色并更新版本/排序。
- `inventory_items` 默认 16 条示例数据全部是《鸣潮》周边，周边档案全账号共享；种子数据只建立公共档案，不默认加入任何账号的库存列表，初始库存数量均为 0。商品已分配系列并用 `inventory_item_characters` 关联角色。
- 新增商品时如果填写了不存在的 IP 名称，后端会自动在 `ips` 表建档；`role` 字段传「今汐 / 守岸人」会拆分写入角色字典和中间表。`category` 必须传末级子类名称，`seriesId` 为可选。请求不再需要 `name`（传了也会被忽略）。
- 新增商品**不需要传 `sku`**：SKU 由后端自动生成（`MW-` 开头）。编辑商品时保留原 SKU。
- 每日备份示例（任选其一）：
  - 用 sqlite3 命令行：`sqlite3 data/millet-warehouse.db ".backup 'backup/millet-$(date +%F).db'"`
  - 停服或低峰时复制 `millet-warehouse.db`、`.db-wal`、`.db-shm`
  - 定期把备份上传到 OSS / COS，并验证能恢复
- 数据库文件、`.env` 已在 `.gitignore` 中，不要提交到 Git。

## 环境变量

| 变量                 | 默认值                    | 说明                                         |
| -------------------- | ------------------------- | -------------------------------------------- |
| `HOST`               | `127.0.0.1`               | 监听地址，同机 Nginx 反代保持默认            |
| `PORT`               | `8000`                    | 端口                                         |
| `NODE_ENV`           | `development`             | `production` 时校验 JWT_SECRET               |
| `DATABASE_PATH`      | `./data/millet-warehouse.db` | SQLite 文件路径                          |
| `UPLOAD_DIR`         | `./uploads`                  | 商品图片等上传文件目录                    |
| `JWT_SECRET`         | 无（开发有内置兜底）      | JWT 签名密钥，生产必须设置随机长字符串       |
| `JWT_EXPIRES_IN`     | `7d`                      | access token 有效期                          |
| `CORS_ORIGIN`        | `http://localhost:3006,http://127.0.0.1:3006` | 允许跨域的前端来源，多个用逗号分隔 |

## 生产部署（2 核 2G 单机即可）

```bash
pnpm install --prod=false
pnpm build
# 用 pm2 或 systemd 守护：
NODE_ENV=production node dist/index.js
```

Nginx 把 `/api` 反代到后端；前端 Vue 仍由 Nginx 托管 `dist` 静态文件：

```nginx
server {
    listen 80;
    server_name your-domain.com;

    root /var/www/millet-warehouse/dist;
    index index.html;

    location / {
        try_files $uri $uri/ /index.html;
    }

    location /api/ {
        proxy_pass http://127.0.0.1:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

前端仓库的 `.env.production` 已把 `VITE_API_URL` 设为 `/`，生产环境走同源 `/api`，不需要额外配置 CORS。

## 后续计划

- [ ] 修改默认账号密码、补充用户管理
- [ ] 入库 / 出库登记、库存流水（数据库事务保证库存与流水一致）
- [ ] 盘点
- [ ] 每日自动备份脚本
