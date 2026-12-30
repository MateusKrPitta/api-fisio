import User from '#models/user'
import Company from '#models/company'
import { signupValidator } from '#validators/user'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import AuditService from '#services/audit_service'
import { DateTime } from 'luxon'

const TRIAL_DAYS = 7

export default class NewAccountController {
  async store({ request, response }: HttpContext) {
    const {
      fullName,
      clinicName,
      crefito,
      phone,
      cnpj,
      address,
      referralSource,
      teamSize,
      primaryGoal,
      email,
      password,
    } = await request.validateUsing(signupValidator)

    const trialEndsAt = DateTime.now().plus({ days: TRIAL_DAYS })

    const { company, user } = await db.transaction(async (trx) => {
      // Cria clínica isolada com 7 dias grátis no Plano Prata (multi-tenant)
      const createdCompany = await Company.create(
        {
          name: clinicName || `Clínica ${fullName}`,
          cnpj: cnpj || null,
          crefito,
          email,
          phone: phone || null,
          address: address || null,
          referralSource: referralSource || null,
          teamSize: teamSize || null,
          primaryGoal: primaryGoal || null,
          status: 'active',
          plan: 'silver',
          maxPhysios: 3,
          maxSecretaries: 1,
          monthlyPrice: 149,
          subscriptionStatus: 'trial',
          trialEndsAt,
        },
        { client: trx }
      )

      const createdUser = await User.create(
        {
          fullName,
          crefito,
          phone: phone || null,
          email,
          password,
          role: 'clinic_admin',
          companyId: createdCompany.id,
          active: true,
        },
        { client: trx }
      )

      return { company: createdCompany, user: createdUser }
    })

    const token = await User.accessTokens.create(user, ['*'], {
      expiresIn: '10 hours',
    })

    try {
      await AuditService.log({
        userId: user.id,
        companyId: company.id,
        action: 'CREATE',
        tableName: 'companies',
        recordId: company.id,
        newData: {
          source: 'self_signup_trial',
          plan: company.plan,
          referralSource: company.referralSource,
          teamSize: company.teamSize,
          primaryGoal: company.primaryGoal,
          trialEndsAt: trialEndsAt.toISO(),
          ip: request.ip(),
        },
      })
    } catch (err) {
      logger.warn({ err, companyId: company.id }, 'Falha não-bloqueante ao auditar cadastro trial')
    }

    logger.info(
      { userId: user.id, companyId: company.id, plan: company.plan },
      'Nova clínica criada em período de teste grátis (7 dias)'
    )

    return response.status(201).json({
      message: `Conta criada com sucesso! Seus ${TRIAL_DAYS} dias grátis no Plano Prata já começaram.`,
      user: {
        id: user.id,
        fullName: user.fullName,
        crefito: user.crefito,
        email: user.email,
        role: user.role,
        companyId: user.companyId,
        phone: user.phone,
        avatarUrl: user.avatarUrl,
        active: user.active,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
        initials: user.initials,
        company: {
          id: company.id,
          name: company.name,
          cnpj: company.cnpj,
          crefito: company.crefito,
          email: company.email,
          phone: company.phone,
          address: company.address,
          referralSource: company.referralSource,
          teamSize: company.teamSize,
          primaryGoal: company.primaryGoal,
          logoUrl: company.logoUrl,
          status: company.status,
          plan: company.plan,
          maxPhysios: company.maxPhysios,
          maxSecretaries: company.maxSecretaries,
          subscriptionStatus: company.subscriptionStatus,
          trialEndsAt: company.trialEndsAt?.toISO() || null,
          dueDay: company.dueDay,
          monthlyPrice: company.monthlyPrice ? Number(company.monthlyPrice) : 149,
        },
      },
      token: token.value!.release(),
    })
  }
}
