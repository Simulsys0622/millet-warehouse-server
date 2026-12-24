import 'dotenv/config'
import path from 'node:path'

const isProd = process.env.NODE_ENV === 'production'
const rawSecret = process.env.JWT_SECRET?.trim()

if (isProd && (!rawSecret || rawSecret === 'replace-with-a-long-random-secret')) {
  throw new Error('生产环境必须设置安全的 JWT_SECRET')
}

export const env = {
  isProd,
  host: process.env.HOST?.trim() || '127.0.0.1',
  port: Number(process.env.PORT || 8000),
  databasePath: path.resolve(
    process.cwd(),
    process.env.DATABASE_PATH?.trim() || './data/millet-warehouse.db'
  ),
  uploadDir: path.resolve(process.cwd(), process.env.UPLOAD_DIR?.trim() || './uploads'),
  jwtSecret: rawSecret || 'dev-only-secret-change-me',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN?.trim() || '7d',
  corsOrigins: (process.env.CORS_ORIGIN || 'http://localhost:3006,http://127.0.0.1:3006')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean),
  allowResetDemo: process.env.ALLOW_RESET_DEMO !== 'false'
}
