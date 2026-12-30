import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import FinancialRecord from '#models/financial_record'
import {
  createFinancialRecordValidator,
  updateFinancialRecordValidator,
} from '#validators/financial_record'
import Appointment from '#models/appointment'
import Patient from '#models/patient'
import User from '#models/user'
import Company from '#models/company'
import { DateTime } from 'luxon'
import FinancialRecordPolicy from '#policies/financial_record_policy'
import AuditService from '#services/audit_service'
import NotificationService from '#services/notification_service'

export default class FinancialRecordsController {
  /**
   * Helper to check if company plan allows expenses & payroll (Prata / Ouro / SuperAdmin)
   */
  private async checkPlanAllowance(user: any): Promise<{ allowed: boolean; plan: string }> {
    if (user.role === 'superadmin') {
      return { allowed: true, plan: 'gold' }
    }
    if (!user.companyId) {
      return { allowed: false, plan: 'bronze' }
    }
    const company = await Company.query().where('id', user.companyId).select('id', 'plan').first()
    if (!company) {
      return { allowed: false, plan: 'bronze' }
    }
    const plan = (company.plan || 'bronze').toLowerCase()
    const allowed = plan === 'silver' || plan === 'gold'
    return { allowed, plan }
  }

  /**
   * Helper to apply role & company scope
   */
  private applyScope(query: any, user: any) {
    if (user.role === 'superadmin') {
      return query
    }
    if (user.role === 'clinic_admin' && user.companyId) {
      return query.where((q: any) => {
        q.where('company_id', user.companyId).orWhere('user_id', user.id)
      })
    }
    return query.where('user_id', user.id)
  }

  /**
   * Apply date, period, status, type, patient, category, search filters
   */
  private applyFilters(query: any, request: any) {
    const period = request.input('period', 'month') // today | week | month | last_month | all
    const status = request.input('status', 'all') // all | baixado | pendente | cancelado
    const type = request.input('type', 'all') // all | receita | despesa
    const category = request.input('category')
    const patientId = request.input('patientId')
    const recipientUserId = request.input('recipientUserId') || request.input('recipient_user_id')
    const referenceMonth = request.input('referenceMonth') || request.input('reference_month')
    const search = request.input('search')

    const startDate = request.input('startDate') || request.input('start_date')
    const endDate = request.input('endDate') || request.input('end_date')
    const year = request.input('year')
    const month = request.input('month')

    const now = DateTime.now()
    if (startDate && endDate) {
      query.whereBetween('date', [startDate, endDate])
    } else if (startDate) {
      query.where('date', '>=', startDate)
    } else if (endDate) {
      query.where('date', '<=', endDate)
    } else if (year && month) {
      const selectedMonth = DateTime.fromObject({ year: Number(year), month: Number(month), day: 1 })
      const startOfMonth = selectedMonth.startOf('month').toISODate()!
      const endOfMonth = selectedMonth.endOf('month').toISODate()!
      query.whereBetween('date', [startOfMonth, endOfMonth])
    } else if (period === 'today') {
      const todayStr = now.toISODate()!
      query.where('date', todayStr)
    } else if (period === 'week') {
      const startOfWeek = now.startOf('week').toISODate()!
      const endOfWeek = now.endOf('week').toISODate()!
      query.whereBetween('date', [startOfWeek, endOfWeek])
    } else if (period === 'month') {
      const startOfMonth = now.startOf('month').toISODate()!
      const endOfMonth = now.endOf('month').toISODate()!
      query.whereBetween('date', [startOfMonth, endOfMonth])
    } else if (period === 'last_month') {
      const lastMonth = now.minus({ months: 1 })
      const startOfLastMonth = lastMonth.startOf('month').toISODate()!
      const endOfLastMonth = lastMonth.endOf('month').toISODate()!
      query.whereBetween('date', [startOfLastMonth, endOfLastMonth])
    }

    // Filter by status
    if (status && status !== 'all') {
      query.where('status', status)
    }

    // Filter by type
    if (type && type !== 'all') {
      query.where('type', type)
    }

    // Filter by category
    if (category && category !== 'all') {
      query.where('category', category)
    }

    // Filter by patient
    if (patientId) {
      query.where('patient_id', patientId)
    }

    // Filter by recipient user
    if (recipientUserId) {
      query.where('recipient_user_id', recipientUserId)
    }

    // Filter by professional / employee (single or multiple IDs)
    const rawUserId = request.input('userId') || request.input('user_id')
    if (rawUserId) {
      const userIds = (Array.isArray(rawUserId) ? rawUserId : [rawUserId])
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && id > 0)
      if (userIds.length > 0) {
        query.where((q: any) => {
          q.whereIn('user_id', userIds).orWhereIn('recipient_user_id', userIds)
        })
      }
    }

    // Filter by reference month
    if (referenceMonth) {
      query.where('reference_month', referenceMonth)
    }

    // Filter by search term (SQLite + PostgreSQL compatible via whereILike)
    if (search && search.trim()) {
      const term = `%${search.trim()}%`
      query.where((q: any) => {
        q.whereILike('title', term)
          .orWhereHas('patient', (pQuery: any) => {
            pQuery.whereILike('name', term)
          })
          .orWhereHas('recipientUser', (uQuery: any) => {
            uQuery.whereILike('full_name', term)
          })
      })
    }
  }

  /**
   * Get financial summary metrics and transaction list with filters.
   */
  async index({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()

    if (user.role !== 'superadmin' && user.role !== 'clinic_admin') {
      return response.forbidden({
        error: 'Apenas administradores podem acessar o módulo financeiro.',
        message: 'Apenas administradores podem acessar o módulo financeiro.',
      })
    }

    // Auto-sincronizar atendimentos existentes em micro-lotes para não onerar o banco
    try {
      const unlinkedQuery = Appointment.query()
        .select('id', 'user_id', 'patient_id', 'status', 'date')
        .whereDoesntHave('financialRecord', () => {})
        .preload('patient', (pQuery) => pQuery.select('id', 'name', 'session_rate'))
        .limit(20)
      this.applyScope(unlinkedQuery, user)
      const unlinkedAppointments = await unlinkedQuery


      if (unlinkedAppointments.length > 0) {
        const toInsert: any[] = []
        for (const app of unlinkedAppointments) {
          const pRate = app.patient ? Number(app.patient.sessionRate || 0) : 0
          const pName = app.patient ? app.patient.fullName || app.patient.name : 'Paciente'
          const st = (app.status || 'pendente').toLowerCase()
          const isBaixado = st === 'finalizado' || st === 'confirmado'
          const isCanceled = st === 'cancelado' || st === 'desmarcado' || st === 'ausente'
          const recStatus = isCanceled ? 'cancelado' : isBaixado ? 'baixado' : 'pendente'

          const appDate = app.date
            ? typeof app.date === 'string'
              ? DateTime.fromISO(app.date)
              : app.date
            : DateTime.now()

          toInsert.push({
            userId: app.userId || user.id,
            companyId: user.companyId || null,
            patientId: app.patientId || null,
            appointmentId: app.id,
            title: `Atendimento - ${pName}`,
            amount: pRate,
            type: 'receita',
            status: recStatus,
            paymentMethod: 'pix',
            date: appDate,
            paidAt: recStatus === 'baixado' ? DateTime.now() : null,
          })
        }
        if (toInsert.length > 0) {
          await FinancialRecord.createMany(toInsert)
        }
      }
    } catch (e) {
      logger.error({ err: e }, 'Erro na auto-sincronização financeira')
    }

    // 1. Calculate Summary aggregates on a clean query without preloads
    const summaryQuery = FinancialRecord.query()
    this.applyScope(summaryQuery, user)
    this.applyFilters(summaryQuery, request)

    const summaryData = await summaryQuery
      .select('type', 'status')
      .sum('amount as total')
      .count('* as count')
      .groupBy('type', 'status')

    let totalBaixado = 0
    let totalPendente = 0
    let totalCancelado = 0
    let totalDespesas = 0
    let totalDespesasPendentes = 0
    let sessoesBaixadasCount = 0

    for (const row of summaryData) {
      const val = Number((row as any).$extras?.total ?? (row as any).total ?? 0)
      const count = Number((row as any).$extras?.count ?? (row as any).count ?? 0)

      if (row.type === 'receita') {
        if (row.status === 'baixado') {
          totalBaixado += val
          sessoesBaixadasCount += count
        } else if (row.status === 'pendente') {
          totalPendente += val
        } else if (row.status === 'cancelado') {
          totalCancelado += val
        }
      } else if (row.type === 'despesa') {
        if (row.status === 'baixado') {
          totalDespesas += val
        } else if (row.status === 'pendente') {
          totalDespesasPendentes += val
        }
      }
    }

    // 2. Fetch paginated records with only essential fields for the financial table
    const page = Math.max(1, Number(request.input('page', 1)) || 1)
    const rawLimit = Number(request.input('limit', 10)) || 10
    const limit = Math.min(Math.max(1, rawLimit), 100)

    const buildPaginatedQuery = () => {
      const q = FinancialRecord.query()
      this.applyScope(q, user)
      this.applyFilters(q, request)
      return q
        .select(
          'id',
          'patient_id',
          'recipient_user_id',
          'category',
          'title',
          'amount',
          'type',
          'status',
          'payment_method',
          'date'
        )
        .preload('patient', (pQuery) => pQuery.select('id', 'name'))
        .preload('recipientUser', (uQuery) => uQuery.select('id', 'full_name'))
        .orderBy('date', 'desc')
        .orderBy('id', 'desc')
    }

    let paginatedRecordsData = await buildPaginatedQuery().paginate(page, limit)

    const total = Number(paginatedRecordsData.total || 0)
    const lastPage = Math.max(1, Math.ceil(total / limit))

    if (total > 0 && page > lastPage) {
      paginatedRecordsData = await buildPaginatedQuery().paginate(lastPage, limit)
    }

    const paginatedRecords = paginatedRecordsData.all()
    const currentPage = Math.min(page, lastPage)

    const { plan, allowed: planAllowsExpenses } = await this.checkPlanAllowance(user)

    return {
      plan,
      planAllowsExpenses,
      summary: {
        totalBaixado,
        totalPendente,
        totalCancelado,
        totalDespesas,
        totalDespesasPendentes,
        saldoLiquido: totalBaixado - totalDespesas,
        sessoesBaixadasCount,
        totalRecordsCount: total,
      },
      records: paginatedRecords,
      meta: {
        total,
        perPage: limit,
        currentPage,
        lastPage,
        firstPage: 1,
        hasMorePages: currentPage < lastPage,
      },
    }
  }

  /**
   * Create a manual financial transaction or entry.
   */
  async store({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()

    if (user.role !== 'superadmin' && user.role !== 'clinic_admin') {
      return response.forbidden({ error: 'Apenas administradores podem lançar movimentações financeiras.' })
    }

    const {
      patientId,
      appointmentId,
      recipientUserId,
      category,
      referenceMonth,
      title,
      amount,
      type,
      status,
      paymentMethod,
      date,
    } = await request.validateUsing(createFinancialRecordValidator)

    const numericAmount = Number(amount)
    if (!Number.isFinite(numericAmount) || numericAmount < 0) {
      return response.badRequest({ error: 'Valor financeiro inválido.' })
    }

    // Validação multi-tenant das chaves estrangeiras para evitar IDOR cross-tenant (incluindo companyId null)
    if (user.role !== 'superadmin') {
      if (patientId) {
        const targetPatient = await Patient.find(Number(patientId))
        const allowedPatient =
          targetPatient &&
          (user.companyId
            ? targetPatient.companyId === user.companyId
            : targetPatient.userId === user.id)
        if (!allowedPatient) {
          return response.forbidden({ error: 'Paciente inválido ou pertencente a outra clínica.' })
        }
      }
      if (recipientUserId) {
        const targetRecipient = await User.find(Number(recipientUserId))
        const allowedRecipient =
          targetRecipient &&
          (user.companyId
            ? targetRecipient.companyId === user.companyId
            : targetRecipient.id === user.id)
        if (!allowedRecipient) {
          return response.forbidden({ error: 'Profissional destinatário inválido ou pertencente a outra clínica.' })
        }
      }
      if (appointmentId) {
        const targetApp = await Appointment.find(Number(appointmentId))
        const allowedApp =
          targetApp &&
          (user.companyId ? targetApp.companyId === user.companyId : targetApp.userId === user.id)
        if (!allowedApp) {
          return response.forbidden({ error: 'Agendamento inválido ou pertencente a outra clínica.' })
        }
      }
    }

    const recordType = type || 'receita'

    // Plan check: Expenses are allowed only on Silver & Gold plans
    if (recordType === 'despesa') {
      const { allowed, plan } = await this.checkPlanAllowance(user)
      if (!allowed) {
        return response.forbidden({
          error: `O cadastro e gestão de Saídas/Despesas está disponível exclusivamente para os planos Prata e Ouro. Seu plano atual é ${plan.toUpperCase()}.`,
        })
      }
    }

    const recordDate = typeof date === 'string' ? DateTime.fromISO(date) : DateTime.now()
    const recordStatus = status || 'pendente'

    const record = await FinancialRecord.create({
      userId: user.id,
      companyId: user.companyId || null,
      patientId: patientId ? Number(patientId) : null,
      appointmentId: appointmentId ? Number(appointmentId) : null,
      recipientUserId: recipientUserId ? Number(recipientUserId) : null,
      category: category || (recordType === 'despesa' ? 'outros' : null),
      referenceMonth: referenceMonth || null,
      title,
      amount: Number(amount) || 0,
      type: recordType,
      status: recordStatus,
      paymentMethod: paymentMethod || 'pix',
      date: recordDate,
      paidAt: recordStatus === 'baixado' ? DateTime.now() : null,
    })

    if (record.patientId) {
      await record.load('patient', (pQuery) =>
        pQuery.select('id', 'name', 'cpf', 'phone', 'session_rate')
      )
    }

    if (record.recipientUserId) {
      await record.load('recipientUser', (uQuery) =>
        uQuery.select('id', 'full_name', 'email', 'role', 'pix_key', 'compensation_type')
      )
    }

    if (record.appointmentId) {
      await record.load('appointment', (aQuery) =>
        aQuery.select(
          'id',
          'user_id',
          'patient_id',
          'specialty',
          'date',
          'start_time',
          'end_time',
          'status',
          'notes'
        )
      )
    }

    return response.created(record)
  }

  /**
   * Update financial record (e.g. Dar baixa manual, alterar método de pagamento, etc).
   */
  async update({ auth, params, request, response, bouncer }: HttpContext) {
    const user = auth.getUserOrFail()

    const query = FinancialRecord.query().where('id', params.id)
    this.applyScope(query, user)
    const record = await query.first()

    if (!record) {
      return response.notFound({ error: 'Registro financeiro não encontrado.' })
    }

    await bouncer.with(FinancialRecordPolicy).authorize('edit', record)

    const {
      title,
      amount,
      type,
      category,
      recipientUserId,
      referenceMonth,
      status,
      paymentMethod,
      date,
    } = await request.validateUsing(updateFinancialRecordValidator)

    if (type === 'despesa' || record.type === 'despesa') {
      const { allowed, plan } = await this.checkPlanAllowance(user)
      if (!allowed) {
        return response.forbidden({
          error: `O gerenciamento de despesas é exclusivo para os planos Prata e Ouro. Seu plano é ${plan.toUpperCase()}.`,
        })
      }
    }

    if (title) record.title = title
    if (amount !== undefined) {
      const numericAmount = Number(amount)
      if (!Number.isFinite(numericAmount) || numericAmount < 0) {
        return response.badRequest({ error: 'Valor financeiro inválido.' })
      }
      record.amount = numericAmount
    }
    if (type) record.type = type
    if (category !== undefined) record.category = category
    if (recipientUserId !== undefined) {
      if (recipientUserId && user.role !== 'superadmin') {
        const targetRecipient = await User.find(Number(recipientUserId))
        const allowedRecipient =
          targetRecipient &&
          (user.companyId
            ? targetRecipient.companyId === user.companyId
            : targetRecipient.id === user.id)
        if (!allowedRecipient) {
          return response.forbidden({ error: 'Profissional destinatário inválido ou pertencente a outra clínica.' })
        }
      }
      record.recipientUserId = recipientUserId ? Number(recipientUserId) : null
    }
    if (referenceMonth !== undefined) record.referenceMonth = referenceMonth
    if (paymentMethod) record.paymentMethod = paymentMethod
    if (date) record.date = typeof date === 'string' ? DateTime.fromISO(date) : date

    const previousStatus = record.status
    const previousPaidAt = record.paidAt ? record.paidAt.toISO() : null

    if (status && status !== record.status) {
      record.status = status
      if (status === 'baixado') {
        record.paidAt = DateTime.now()
      } else {
        record.paidAt = null
      }
    }

    await record.save()

    if (status && status !== previousStatus) {
      const isReversal = previousStatus === 'baixado' && record.status === 'pendente'
      if (isReversal) {
        logger.info(
          { recordId: record.id, userId: user.id, companyId: record.companyId, amount: record.amount },
          'Baixa financeira estornada para pendente'
        )
        await NotificationService.notifyFinancialReversal({
          companyId: record.companyId || user.companyId || null,
          actorName: user.fullName || user.email || 'Administrador',
          recordId: record.id,
          title: record.title,
          amount: Number(record.amount || 0),
        })
      }

      await AuditService.log({
        userId: user.id,
        companyId: record.companyId || user.companyId || null,
        action: 'UPDATE',
        tableName: 'financial_records',
        recordId: record.id,
        oldData: {
          status: previousStatus,
          paidAt: previousPaidAt,
          amount: record.amount,
          title: record.title,
        },
        newData: {
          status: record.status,
          paidAt: record.paidAt ? record.paidAt.toISO() : null,
          amount: record.amount,
          title: record.title,
          event: isReversal ? 'REVERSAL' : 'STATUS_CHANGE',
        },
      })
    }

    if (record.patientId) {
      await record.load('patient', (pQuery) =>
        pQuery.select('id', 'name', 'cpf', 'phone', 'session_rate')
      )
    }

    if (record.recipientUserId) {
      await record.load('recipientUser', (uQuery) =>
        uQuery.select('id', 'full_name', 'email', 'role', 'pix_key', 'compensation_type')
      )
    }

    if (record.appointmentId) {
      await record.load('appointment', (aQuery) =>
        aQuery.select(
          'id',
          'user_id',
          'patient_id',
          'specialty',
          'date',
          'start_time',
          'end_time',
          'status',
          'notes'
        )
      )
    }

    return response.ok(record)
  }

  /**
   * Delete financial record.
   */
  async destroy({ auth, params, response, bouncer }: HttpContext) {
    const user = auth.getUserOrFail()

    const query = FinancialRecord.query().where('id', params.id)
    this.applyScope(query, user)
    const record = await query.first()

    if (!record) {
      return response.notFound({ error: 'Registro financeiro não encontrado.' })
    }

    await bouncer.with(FinancialRecordPolicy).authorize('delete', record)

    const deletedSnapshot = {
      title: record.title,
      amount: record.amount,
      type: record.type,
      status: record.status,
      paidAt: record.paidAt ? record.paidAt.toISO() : null,
    }

    await record.delete()

    await AuditService.log({
      userId: user.id,
      companyId: record.companyId || user.companyId || null,
      action: 'DELETE',
      tableName: 'financial_records',
      recordId: record.id,
      oldData: deletedSnapshot,
    })

    return response.ok({ message: 'Registro financeiro excluído com sucesso.' })
  }

  /**
   * Preview Payroll calculation for team members in a specific reference month (Prata & Ouro).
   */
  async payrollPreview({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()

    if (user.role !== 'superadmin' && user.role !== 'clinic_admin') {
      return response.forbidden({ error: 'Apenas administradores podem visualizar a folha de pagamento.' })
    }

    const { allowed, plan } = await this.checkPlanAllowance(user)
    if (!allowed) {
      return response.forbidden({
        error: `O Módulo de Folha de Pagamento e Repasses é exclusivo para os planos Prata e Ouro. Seu plano é ${plan.toUpperCase()}.`,
      })
    }

    const now = DateTime.now()
    const year = Number(request.input('year', now.year))
    const month = Number(request.input('month', now.month))
    const refMonth = `${year}-${String(month).padStart(2, '0')}`

    const startOfMonth = DateTime.fromObject({ year, month, day: 1 }).startOf('month').toISODate()!
    const endOfMonth = DateTime.fromObject({ year, month, day: 1 }).endOf('month').toISODate()!

    // Fetch team members (only payroll-relevant columns, omitting password & base64 avatar_url)
    const teamQuery = User.query()
      .select(
        'id',
        'full_name',
        'role',
        'pix_key',
        'payment_day',
        'compensation_type',
        'base_salary',
        'session_rate',
        'commission_percentage'
      )
      .where('active', true)
      .orderBy('fullName', 'asc')
    if (user.role === 'superadmin') {
      const qCompanyId = request.input('companyId')
      if (qCompanyId) teamQuery.where('companyId', Number(qCompanyId))
    } else if (user.companyId) {
      teamQuery.where('companyId', user.companyId)
    } else {
      teamQuery.where('id', user.id)
    }

    // Fetch attended appointments in the month (only id, user_id, patient_id + session_rate — never notes/images)
    const appointmentsQuery = Appointment.query()
      .select('id', 'user_id', 'patient_id')
      .whereBetween('date', [startOfMonth, endOfMonth])
      .whereIn('status', ['finalizado', 'confirmado'])
      .preload('patient', (pQuery) => pQuery.select('id', 'session_rate'))

    if (user.companyId) {
      appointmentsQuery.where('companyId', user.companyId)
    }

    // Fetch existing payroll financial records for this month
    const existingRecordsQuery = FinancialRecord.query()
      .select('id', 'recipient_user_id', 'status')
      .where('type', 'despesa')
      .where('category', 'salario')
      .where('reference_month', refMonth)

    this.applyScope(existingRecordsQuery, user)

    const [team, appointments, existingRecords] = await Promise.all([
      teamQuery,
      appointmentsQuery,
      existingRecordsQuery,
    ])

    const payrollItems = []
    let totalPayrollAmount = 0
    let totalPaidAmount = 0
    let totalPendingAmount = 0

    for (const member of team) {
      // Find appointments assigned to this physiotherapist/user
      const memberAppointments = appointments.filter((app) => app.userId === member.id)
      const sessionCount = memberAppointments.length

      let grossRevenue = 0
      for (const app of memberAppointments) {
        const rate = app.patient ? Number(app.patient.sessionRate || 0) : 0
        grossRevenue += rate
      }

      const compType = member.compensationType || (member.role === 'secretary' ? 'fixed' : member.role === 'clinic_admin' ? 'pro_labore' : 'per_session')
      const baseSalary = member.baseSalary ? Number(member.baseSalary) : 0
      const sessionRate = member.sessionRate ? Number(member.sessionRate) : 0
      const commissionPct = member.commissionPercentage ? Number(member.commissionPercentage) : 0

      let calculatedAmount = 0
      let calculationDetails = ''

      if (compType === 'fixed' || compType === 'pro_labore') {
        calculatedAmount = baseSalary
        calculationDetails = `Salário Fixo: R$ ${baseSalary.toFixed(2).replace('.', ',')}`
      } else if (compType === 'per_session') {
        calculatedAmount = sessionCount * sessionRate
        calculationDetails = `${sessionCount} sessão(ões) × R$ ${sessionRate.toFixed(2).replace('.', ',')}`
      } else if (compType === 'percentage') {
        calculatedAmount = (commissionPct / 100) * grossRevenue
        calculationDetails = `${commissionPct}% sobre faturamento bruto (R$ ${grossRevenue.toFixed(2).replace('.', ',')})`
      } else if (compType === 'hybrid') {
        const sessionTotal = sessionRate > 0 ? sessionCount * sessionRate : (commissionPct / 100) * grossRevenue
        calculatedAmount = baseSalary + sessionTotal
        calculationDetails = `Fixo (R$ ${baseSalary.toFixed(2).replace('.', ',')}) + Atendimentos (R$ ${sessionTotal.toFixed(2).replace('.', ',')})`
      } else {
        calculatedAmount = baseSalary
        calculationDetails = `Valor fixo: R$ ${baseSalary.toFixed(2).replace('.', ',')}`
      }

      // Check if financial record already exists
      const existingRecord = existingRecords.find((rec) => rec.recipientUserId === member.id)
      const isLaunched = Boolean(existingRecord)
      const launchStatus = existingRecord ? existingRecord.status : 'nao_lancado'

      totalPayrollAmount += calculatedAmount
      if (launchStatus === 'baixado') {
        totalPaidAmount += calculatedAmount
      } else {
        totalPendingAmount += calculatedAmount
      }

      payrollItems.push({
        userId: member.id,
        fullName: member.fullName,
        role: member.role,
        pixKey: member.pixKey,
        paymentDay: member.paymentDay,
        compensationType: compType,
        sessionRate,
        commissionPercentage: commissionPct,
        sessionCount,
        grossRevenue,
        calculatedAmount,
        calculationDetails,
        isLaunched,
        launchStatus,
        financialRecordId: existingRecord?.id || null,
      })
    }

    return response.ok({
      referenceMonth: refMonth,
      year,
      month,
      summary: {
        totalPayrollAmount,
        totalPaidAmount,
        totalPendingAmount,
        totalMembers: payrollItems.length,
        totalSessionsAttended: appointments.length,
      },
      items: payrollItems,
    })
  }

  /**
   * Generate Financial Records for Payroll items (Prata & Ouro).
   */
  async payrollGenerate({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()

    if (user.role !== 'superadmin' && user.role !== 'clinic_admin') {
      return response.forbidden({ error: 'Apenas administradores podem fechar a folha de pagamento.' })
    }

    const { allowed, plan } = await this.checkPlanAllowance(user)
    if (!allowed) {
      return response.forbidden({
        error: `O Fechamento de Folha de Pagamento é exclusivo para os planos Prata e Ouro. Seu plano é ${plan.toUpperCase()}.`,
      })
    }

    const { year, month, items } = request.only(['year', 'month', 'items'])
    if (!year || !month || !Array.isArray(items) || items.length === 0) {
      return response.badRequest({ error: 'Ano, mês e lista de profissionais são obrigatórios.' })
    }

    const refMonth = `${year}-${String(month).padStart(2, '0')}`
    const paymentDateStr = `${year}-${String(month).padStart(2, '0')}-05`
    const defaultDate = DateTime.fromISO(paymentDateStr).isValid
      ? DateTime.fromISO(paymentDateStr)
      : DateTime.now()

    const createdRecords: any[] = []

    for (const item of items) {
      const recipientId = Number(item.userId)
      const amount = Number(item.amount) || 0

      if (!recipientId || amount <= 0) continue

      const targetUser = await User.find(recipientId)
      if (!targetUser) continue
      if (user.role !== 'superadmin' && (!user.companyId || targetUser.companyId !== user.companyId)) {
        continue
      }

      let existingRecordQuery = FinancialRecord.query()
        .where('recipient_user_id', recipientId)
        .where('category', 'salario')
        .where('reference_month', refMonth)

      if (user.companyId) {
        existingRecordQuery = existingRecordQuery.where('company_id', user.companyId)
      } else {
        existingRecordQuery = existingRecordQuery.whereNull('company_id')
      }

      const existingRecord = await existingRecordQuery.first()

      const title = item.title || `Salário / Repasse - ${targetUser.fullName} (${refMonth})`
      const payStatus = item.status === 'baixado' ? 'baixado' : 'pendente'
      const payMethod = item.paymentMethod || 'pix'
      const payDate = item.date ? DateTime.fromISO(item.date) : defaultDate

      if (existingRecord) {
        existingRecord.amount = amount
        existingRecord.title = title
        existingRecord.status = payStatus
        existingRecord.paymentMethod = payMethod
        existingRecord.date = payDate
        existingRecord.paidAt = payStatus === 'baixado' ? DateTime.now() : null
        await existingRecord.save()
        createdRecords.push(existingRecord)
      } else {
        const newRecord = await FinancialRecord.create({
          userId: user.id,
          companyId: user.companyId || null,
          recipientUserId: recipientId,
          category: 'salario',
          referenceMonth: refMonth,
          title,
          amount,
          type: 'despesa',
          status: payStatus,
          paymentMethod: payMethod,
          date: payDate,
          paidAt: payStatus === 'baixado' ? DateTime.now() : null,
        })
        createdRecords.push(newRecord)
      }
    }

    return response.ok({
      message: `${createdRecords.length} lançamento(s) de folha de pagamento gerado(s) com sucesso no financeiro!`,
      records: createdRecords,
    })
  }
}
