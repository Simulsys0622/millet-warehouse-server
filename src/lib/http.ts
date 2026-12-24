import type { FastifyReply } from 'fastify'

/** 与 Art Design Pro 前端 request 封装一致的响应包裹：{ code, msg, data } */
export function ok<T>(reply: FastifyReply, data: T, msg = 'ok') {
  return reply.code(200).send({ code: 200, msg, data })
}

/** 业务异常，由全局 errorHandler 统一转成 JSON 响应 */
export class AppError extends Error {
  readonly statusCode: number

  constructor(message: string, statusCode = 400) {
    super(message)
    this.name = 'AppError'
    this.statusCode = statusCode
  }
}

export const badRequest = (message: string) => new AppError(message, 400)
export const unauthorized = (message: string) => new AppError(message, 401)
export const notFound = (message: string) => new AppError(message, 404)
export const conflict = (message: string) => new AppError(message, 409)
