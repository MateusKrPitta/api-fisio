import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import { type HttpContext, ExceptionHandler } from '@adonisjs/core/http'

export default class HttpExceptionHandler extends ExceptionHandler {
  /**
   * In debug mode, the exception handler will display verbose errors
   * with pretty printed stack traces.
   */
  protected debug = !app.inProduction

  /**
   * The method is used for handling errors and returning
   * response to the client
   */
  async handle(error: unknown, ctx: HttpContext) {
    const err = error as any

    if (err?.code === 'E_INVALID_CREDENTIALS') {
      const msg = 'E-mail ou senha incorretos. Por favor, verifique os dados informados.'
      return ctx.response.status(400).json({
        error: msg,
        message: msg,
      })
    }

    if (err?.code === 'E_UNAUTHORIZED_ACCESS') {
      const msg = 'Acesso não autorizado. Sua sessão pode ter expirado.'
      return ctx.response.status(401).json({
        error: msg,
        message: msg,
      })
    }

    if (
      err?.code === 'E_ROW_NOT_FOUND' ||
      err?.name === 'ModelNotFoundException' ||
      err?.name === 'RowNotFoundException'
    ) {
      const msg = 'O registro solicitado não foi encontrado no sistema.'
      return ctx.response.status(404).json({
        error: msg,
        message: msg,
      })
    }

    if (err?.messages && Array.isArray(err.messages)) {
      const firstMessage = err.messages[0]?.message || 'Dados inválidos na requisição.'
      return ctx.response.status(422).json({
        error: firstMessage,
        message: firstMessage,
        errors: err.messages,
      })
    }

    if (err?.message && !app.inProduction) {
      logger.error({ err }, 'Unhandled exception')
      return ctx.response.status(err?.status || 500).json({
        error: err.message,
        message: err.message,
      })
    }

    return super.handle(error, ctx)
  }

  /**
   * The method is used to report error to the logging service or
   * the a third party error monitoring service.
   *
   * @note You should not attempt to send a response from this method.
   */
  async report(error: unknown, ctx: HttpContext) {
    return super.report(error, ctx)
  }
}
