import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import { DateTime } from 'luxon'
import CommercialLead from '#models/commercial_lead'
import Company from '#models/company'
import User from '#models/user'
import NotificationService from '#services/notification_service'
import {
  createPublicLeadValidator,
  updateCommercialLeadValidator,
} from '#validators/commercial_lead'

interface BreakdownEntry {
  label: string
  count: number
  percentage: number
}

function buildBreakdown(values: Array<string | null | undefined>, fallbackLabel = 'Não informado'): BreakdownEntry[] {
  const counts = new Map<string, number>()
  let total = 0

  for (const raw of values) {
    const clean = (raw || '').trim()
    if (!clean) continue
    total += 1
    counts.set(clean, (counts.get(clean) || 0) + 1)
  }

  if (total === 0) return []

  return Array.from(counts.entries())
    .map(([label, count]) => ({
      label: label || fallbackLabel,
      count,
      percentage: Number(((count / total) * 100).toFixed(1)),
    }))
    .sort((a, b) => b.count - a.count)
}

export default class CommercialLeadsController {
  /**
   * Public endpoint called by site-fismovie (WhatsApp widget & contact forms)
   */
  public async storePublic({ request, response }: HttpContext) {
    const payload = await request.validateUsing(createPublicLeadValidator)

    const lead = await CommercialLead.create({
      name: payload.name,
      phone: payload.phone,
      email: payload.email || null,
      clinicName: payload.clinicName || null,
      subject: payload.subject || 'Quero demonstração',
      message: payload.message || null,
      sourcePage: payload.sourcePage || '/',
      utmSource: payload.utmSource || null,
      status: 'new',
      notes: null,
    })

    logger.info(
      { leadId: lead.id, subject: lead.subject, sourcePage: lead.sourcePage },
      'Novo lead comercial capturado pelo site'
    )

    // Fail-safe real-time alert + push for superadmins
    try {
      const superadmins = await User.query()
        .select('id')
        .where('role', 'superadmin')
        .where('active', true)

      if (superadmins.length > 0) {
        await NotificationService.createMany(
          superadmins.map((admin) => ({
            userId: admin.id,
            companyId: null,
            category: 'system',
            severity: 'info',
            title: `Novo contato do site · ${lead.name}`,
            message: `${lead.subject}${lead.clinicName ? ` (${lead.clinicName})` : ''} · ${lead.phone}`,
            link: '/admin?tab=acquisition',
            dedupeKey: `commercial_lead:${lead.id}`,
            sendPush: true,
          }))
        )
      }
    } catch (err) {
      logger.warn({ err, leadId: lead.id }, 'Falha não-bloqueante ao notificar superadmin sobre lead')
    }

    return response.status(201).json({
      message: 'Contato registrado com sucesso!',
      lead: {
        id: lead.id,
        name: lead.name,
        phone: lead.phone,
        subject: lead.subject,
        status: lead.status,
      },
    })
  }

  /**
   * SuperAdmin BI & Acquisition Analytics + Paginated Leads CRM
   */
  public async analytics({ auth, request, response }: HttpContext) {
    const user = auth.user!
    if (user.role !== 'superadmin') {
      return response.status(403).json({
        error: 'forbidden',
        message: 'Acesso restrito ao Administrador Geral.',
      })
    }

    const page = Math.max(1, Number(request.input('page', 1)) || 1)
    const limit = Math.min(50, Math.max(1, Number(request.input('limit', 10)) || 10))
    const status = String(request.input('status', 'all') || 'all')
    const search = String(request.input('search', '') || '').trim()

    const [companies, allLeads] = await Promise.all([
      Company.query().select(
        'id',
        'name',
        'plan',
        'status',
        'subscription_status',
        'trial_ends_at',
        'referral_source',
        'team_size',
        'primary_goal',
        'created_at'
      ),
      CommercialLead.query().select('id', 'status', 'subject', 'source_page', 'utm_source', 'created_at'),
    ])

    const now = DateTime.now()
    const totalClinics = companies.length
    const activeTrialClinics = companies.filter(
      (c) =>
        c.subscriptionStatus === 'trial' && (!c.trialEndsAt || c.trialEndsAt >= now)
    ).length
    const expiredTrialClinics = companies.filter(
      (c) => c.subscriptionStatus === 'trial' && c.trialEndsAt && c.trialEndsAt < now
    ).length
    const payingActiveClinics = companies.filter((c) => c.subscriptionStatus === 'active').length
    const conversionDenominator = activeTrialClinics + expiredTrialClinics + payingActiveClinics
    const trialConversionRate =
      conversionDenominator > 0
        ? Number(((payingActiveClinics / conversionDenominator) * 100).toFixed(1))
        : 0

    const referralBreakdown = buildBreakdown(companies.map((c) => c.referralSource))
    const teamSizeBreakdown = buildBreakdown(companies.map((c) => c.teamSize))
    const primaryGoalBreakdown = buildBreakdown(companies.map((c) => c.primaryGoal))

    const leadsBySubject = buildBreakdown(allLeads.map((l) => l.subject))
    const leadsBySourcePage = buildBreakdown(
      allLeads.map((l) => (l.sourcePage === '/ferramentas' ? 'Calculadoras (/ferramentas)' : 'Página inicial (/)'))
    )

    const leadsCounts = {
      total: allLeads.length,
      new: allLeads.filter((l) => l.status === 'new').length,
      contacted: allLeads.filter((l) => l.status === 'contacted').length,
      converted: allLeads.filter((l) => l.status === 'converted').length,
      discarded: allLeads.filter((l) => l.status === 'discarded').length,
    }

    // Paginated CRM list
    const leadsQuery = CommercialLead.query()
      .select(
        'id',
        'name',
        'phone',
        'email',
        'clinic_name',
        'subject',
        'message',
        'source_page',
        'utm_source',
        'status',
        'notes',
        'created_at'
      )
      .orderBy('created_at', 'desc')

    if (status && status !== 'all') {
      leadsQuery.where('status', status)
    }

    if (search) {
      leadsQuery.where((q) => {
        q.whereILike('name', `%${search}%`)
          .orWhereILike('phone', `%${search}%`)
          .orWhereILike('clinic_name', `%${search}%`)
          .orWhereILike('subject', `%${search}%`)
      })
    }

    const paginated = await leadsQuery.paginate(page, limit)
    const paginatedJson = paginated.toJSON()

    return response.ok({
      summary: {
        totalClinics,
        activeTrialClinics,
        expiredTrialClinics,
        payingActiveClinics,
        trialConversionRate,
        topChannel: referralBreakdown[0] || null,
        leads: leadsCounts,
      },
      breakdowns: {
        referralSources: referralBreakdown,
        teamSizes: teamSizeBreakdown,
        primaryGoals: primaryGoalBreakdown,
        leadSubjects: leadsBySubject,
        leadSourcePages: leadsBySourcePage,
      },
      leads: paginatedJson.data,
      meta: {
        total: paginatedJson.meta.total,
        perPage: paginatedJson.meta.perPage,
        currentPage: paginatedJson.meta.currentPage,
        lastPage: paginatedJson.meta.lastPage,
        firstPage: paginatedJson.meta.firstPage,
        hasMorePages: paginatedJson.meta.currentPage < paginatedJson.meta.lastPage,
      },
    })
  }

  /**
   * SuperAdmin lead status / commercial notes update
   */
  public async update({ auth, params, request, response }: HttpContext) {
    const user = auth.user!
    if (user.role !== 'superadmin') {
      return response.status(403).json({
        error: 'forbidden',
        message: 'Acesso restrito ao Administrador Geral.',
      })
    }

    const leadId = Number(params.id)
    if (!Number.isInteger(leadId) || leadId <= 0) {
      return response.badRequest({ error: 'invalid_id', message: 'ID de lead inválido.' })
    }

    const payload = await request.validateUsing(updateCommercialLeadValidator)
    const lead = await CommercialLead.find(leadId)
    if (!lead) {
      return response.notFound({ error: 'not_found', message: 'Lead não encontrado.' })
    }

    if (payload.status !== undefined) lead.status = payload.status
    if (payload.notes !== undefined) lead.notes = payload.notes

    await lead.save()

    return response.ok({
      message: 'Lead atualizado com sucesso.',
      lead: {
        id: lead.id,
        status: lead.status,
        notes: lead.notes,
      },
    })
  }
}
