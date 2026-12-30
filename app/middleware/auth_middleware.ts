import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import type { Authenticators } from '@adonisjs/auth/types'
import { DateTime } from 'luxon'
import Company from '#models/company'

const TRIAL_EXPIRED_ALLOWED_PREFIXES = [
  '/api/v1/account/',
  '/api/v1/subscription-invoices',
  '/api/v1/notifications',
]

/**
 * Auth middleware authenticates HTTP requests and denies access to
 * unauthenticated, deactivated, suspended, or expired-trial accounts.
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
        error: 'account_inactive',
        message: 'Sua conta foi desativada. Entre em contato com o administrador.',
      })
    }

    if (user && user.role !== 'superadmin' && user.companyId) {
      const company = await Company.find(user.companyId)
      if (company && company.status !== 'active') {
        return ctx.response.forbidden({
          error: 'company_suspended',
          message: 'O acesso da sua clínica está suspenso. Entre em contato com o suporte.',
        })
      }

      if (
        company &&
        company.subscriptionStatus === 'trial' &&
        company.trialEndsAt &&
        company.trialEndsAt < DateTime.now()
      ) {
        const reqUrl = ctx.request.url()
        const isAllowedDuringExpiredTrial = TRIAL_EXPIRED_ALLOWED_PREFIXES.some((prefix) =>
          reqUrl.startsWith(prefix)
        )

        if (!isAllowedDuringExpiredTrial) {
          return ctx.response.forbidden({
            error: 'trial_expired',
            message:
              'Seu período de teste grátis de 7 dias encerrou. Ative um plano em Minha Assinatura para continuar usando o FisMovie.',
          })
        }
      }
    }

    return next()
  }
}
