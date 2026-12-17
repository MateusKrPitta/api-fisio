import User from '#models/user'
import Company from '#models/company'
import { signupValidator } from '#validators/user'
import type { HttpContext } from '@adonisjs/core/http'
import UserTransformer from '#transformers/user_transformer'
import { DateTime } from 'luxon'

export default class NewAccountController {
  async store({ request, serialize }: HttpContext) {
    const { fullName, crefito, email, password } = await request.validateUsing(signupValidator)

    // Cria clínica isolada em período de teste (plano bronze) para garantir isolamento multi-tenant
    const company = await Company.create({
      name: `Clínica ${fullName}`,
      email,
      status: 'active',
      plan: 'bronze',
      subscriptionStatus: 'trial',
      trialEndsAt: DateTime.now().plus({ days: 7 }),
    })

    const user = await User.create({
      fullName,
      crefito,
      email,
      password,
      role: 'clinic_admin',
      companyId: company.id,
      active: true,
    })

    await user.load('company')

    const token = await User.accessTokens.create(user, ['*'], {
      expiresIn: '10 hours',
    })

    return serialize({
      user: UserTransformer.transform(user),
      token: token.value!.release(),
    })
  }
}
