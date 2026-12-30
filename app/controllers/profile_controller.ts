import type { HttpContext } from '@adonisjs/core/http'
import Company from '#models/company'

export default class ProfileController {
  async show({ auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    let company: Company | null = null
    if (user.companyId) {
      company = await Company.query()
        .select(
          'id',
          'name',
          'logo_url',
          'status',
          'plan',
          'max_physios',
          'max_secretaries',
          'subscription_status',
          'trial_ends_at',
          'due_day',
          'monthly_price'
        )
        .where('id', user.companyId)
        .first()
    }

    return response.json({
      id: user.id,
      fullName: user.fullName,
      crefito: user.crefito,
      email: user.email,
      role: user.role,
      companyId: user.companyId,
      avatarUrl: user.avatarUrl,
      company: company
        ? {
            id: company.id,
            name: company.name,
            logoUrl: company.logoUrl,
            status: company.status,
            plan: company.plan || 'bronze',
            maxPhysios: company.maxPhysios,
            maxSecretaries: company.maxSecretaries,
            subscriptionStatus: company.subscriptionStatus || 'trial',
            trialEndsAt: company.trialEndsAt?.toISO() || null,
            dueDay: company.dueDay || 10,
            monthlyPrice: company.monthlyPrice ? Number(company.monthlyPrice) : 99.0,
          }
        : null,
    })
  }

  async updateOnboarding({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const dismissedInput = request.input('dismissed')
    const dismissed = dismissedInput === undefined ? true : Boolean(dismissedInput)

    user.onboardingDismissed = dismissed
    await user.save()

    return response.json({
      success: true,
      onboardingDismissed: Boolean(user.onboardingDismissed),
      onboardingCompletedAt: user.onboardingCompletedAt,
    })
  }
}
