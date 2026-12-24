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
- 首次启动会自动创建 `data/millet-warehouse.db`、建立数据表，并写入演示账号、默认 IP 字典和 23 条《鸣潮》示例库存。

常用脚本：

```bash
pnpm dev        # tsx watch 启动开发服务
pnpm typecheck  # tsc --noEmit 类型检查
pnpm build      # 编译到 dist/
pnpm start      # 运行编译后的 dist/index.js
```

## 演示账号

| 账号    | 密码   | 角色      | 说明           |
| ------- | ------ | --------- | -------------- |
| `Super` | `123456` | `R_SUPER` | 星野店长       |
| `Admin` | `123456` | `R_ADMIN` | 仓库管理员     |
| `User`  | `123456` | `R_USER`  | 小葵（普通用户） |

登录与用户信息的返回结构按前端 Art Design Pro 模板约定：登录返回 `{ token, refreshToken }`，`/api/user/info` 返回 `{ userId, userName, email, roles, buttons }`。
前端把 token 原样放在 `Authorization` 请求头（不带 `Bearer ` 前缀），后端两种形式都兼容。

> 上线前请修改默认密码，并把 `ALLOW_RESET_DEMO` 设为 `false`。

## API

统一响应结构（与前端 `src/utils/http` 对应）：

```json
{ "code": 200, "msg": "ok", "data": {} }
```

| 方法   | 地址                         | 说明                                   |
| ------ | ---------------------------- | -------------------------------------- |
| GET    | `/api/health`                | 健康检查（无需登录）                   |
| POST   | `/api/auth/login`            | 登录：`{ userName, password }`         |
| POST   | `/api/auth/logout`           | 退出（语义接口，前端清 token）         |
| GET    | `/api/user/info`             | 当前用户信息（需登录）                 |
| GET    | `/api/ips`                   | IP / 作品字典（需登录）                |
| GET    | `/api/inventory`             | 库存列表（需登录）                     |
| GET    | `/api/inventory/:id`         | 单个商品                               |
| POST   | `/api/inventory`             | 新增商品，SKU 唯一                     |
| PUT    | `/api/inventory/:id`         | 修改商品，SKU 唯一                     |
| DELETE | `/api/inventory/:id`         | 删除商品                               |
| POST   | `/api/inventory/reset-demo`  | 重置 23 条示例库存（R_SUPER / R_ADMIN） |

未登录返回 HTTP 401，参数错误返回 400，SKU 冲突返回 409，不存在返回 404；错误响应同样是 `{ code, msg, data: null }`，`msg` 是可直接展示的中文提示。

## 数据与备份

- 数据库文件：`data/millet-warehouse.db`，SQLite 已开启 `journal_mode=WAL`、`busy_timeout=5000`。
- 已建立三张表：`users`、`ips`、`inventory_items`。`inventory_items.ip_id` 为外键，关联 `ips.id`；接口返回时会 JOIN 出 `ip` 名称，字段仍与前端 `InventoryItem` 保持一致（价格目前为 REAL 元）。
- 初始 `ips` 为「鸣潮」「明日方舟」；`inventory_items` 默认的 23 条示例数据全部是《鸣潮》周边。新增商品时如果填写了不存在的 IP 名称，后端会自动往 `ips` 表新增一条记录，后续加《明日方舟》商品时直接在表单里选择或输入即可。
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
| `JWT_SECRET`         | 无（开发有内置兜底）      | JWT 签名密钥，生产必须设置随机长字符串       |
| `JWT_EXPIRES_IN`     | `7d`                      | access token 有效期                          |
| `CORS_ORIGIN`        | `http://localhost:3006,http://127.0.0.1:3006` | 允许跨域的前端来源，多个用逗号分隔 |
| `ALLOW_RESET_DEMO`   | `true`                    | 是否允许重置示例数据，生产建议 `false`       |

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
- [ ] 库位表、盘点、调拨
- [ ] 每日自动备份脚本
