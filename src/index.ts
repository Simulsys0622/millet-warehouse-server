import { buildApp } from './app.js'
import { env } from './env.js'

const app = await buildApp()

try {
  await app.listen({ host: env.host, port: env.port })
  app.log.info(`Millet Warehouse API ready at http://${env.host}:${env.port}`)
} catch (error) {
  app.log.error(error)
  process.exit(1)
}
