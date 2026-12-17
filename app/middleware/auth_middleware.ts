import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import type { Authenticators } from '@adonisjs/auth/types'
import Company from '#models/company'

/**
 * Auth middleware is used authenticate HTTP requests and deny
 * access to unauthenticated, deactivated, or suspended users/companies.
 */
export default class AuthMiddleware {
  async handle(
    ctx: HttpContext,
    next: NextFn,
    options: {
      guards?: (keyof Authenticators)[]
    } = {}
  ) {
    const user = await ctx.auth.authenticateUsing(options.guards)

    if (user && user.active === false) {
      return ctx.response.unauthorized({
        error: 'Sua conta foi desativada. Entre em contato com o administrador.',
      })
    }

    if (user && user.role !== 'superadmin' && user.companyId) {
      const company = await Company.find(user.companyId)
      if (company && company.status !== 'active') {
        return ctx.response.forbidden({
          error: 'O acesso da sua clínica está suspenso. Entre em contato com o suporte.',
        })
      }
    }

    return next()
  }
}
