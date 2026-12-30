import type { HttpContext } from '@adonisjs/core/http'
import Patient from '#models/patient'
import Appointment from '#models/appointment'
import FinancialRecord from '#models/financial_record'
import User from '#models/user'
import { createPatientValidator, updatePatientValidator } from '#validators/patient'
import { DateTime } from 'luxon'
import PatientPolicy from '#policies/patient_policy'
import AuditService from '#services/audit_service'
import TenantGuardService from '#services/tenant_guard_service'
import db from '@adonisjs/lucid/services/db'

function checkTimeOverlap(startA: string, endA: string, startB: string, endB: string): boolean {
  const eA = endA && endA > startA ? endA : startA
  const eB = endB && endB > startB ? endB : startB
  if (startA === startB) return true
  return startA < eB && eA > startB
}

export default class PatientsController {
  private applyScope(query: any, user: any) {
    if (user.role === 'superadmin') {
      return query
    }
    if (user.role === 'clinic_admin' || user.role === 'secretary') {
      if (user.companyId) {
        return query.where((q: any) => {
          q.where('company_id', user.companyId).orWhere('user_id', user.id)
        })
      }
      return query.where('user_id', user.id)
    }
    // Fisioterapeuta só acessa pacientes vinculados a ele
    return query.where('user_id', user.id)
  }

  /**
   * List patients based on role & company.
   */
  async index({ auth, request }: HttpContext) {
    const user = auth.getUserOrFail()
    const search = request.input('q')
    const page = Math.max(1, Number(request.input('page', 1)) || 1)
    const rawLimit = Number(request.input('limit', 20)) || 20
    const limit = Math.min(Math.max(1, rawLimit), 100) // Teto de segurança para não pesar a memória

    const query = Patient.query()
      .select('id', 'name', 'cpf', 'phone', 'email', 'template_id', 'session_rate', 'user_id', 'created_at')
      .preload('template', (tQuery) => tQuery.select('id', 'title'))
      .preload('user', (uQuery) => uQuery.select('id', 'full_name', 'email', 'crefito'))

    this.applyScope(query, user)

    if (search) {
      query.where((q) => {
        q.whereILike('name', `%${search}%`)
          .orWhere('cpf', 'LIKE', `%${search}%`)
      })
    }

    return await query.orderBy('name', 'asc').paginate(page, limit)
  }

  /**
   * Show a single patient.
   */
  async show({ auth, params, response, bouncer }: HttpContext) {
    const user = auth.getUserOrFail()
    const isSecretary = user.role === 'secretary'

    const query = Patient.query()
      .where('id', params.id)
      .preload('template', (tQuery) => tQuery.select('id', 'title'))
      .preload('user', (uQuery) => uQuery.select('id', 'full_name', 'email', 'crefito'))
      .preload('appointments', (aQuery) => {
        if (isSecretary) {
          aQuery.select('id', 'patient_id', 'user_id', 'date', 'start_time', 'end_time', 'specialty', 'status')
        }
        aQuery.orderBy('date', 'asc').orderBy('start_time', 'asc').limit(100)
      })

    this.applyScope(query, user)

    const patient = await query.first()

    if (!patient) {
      return response.notFound({ error: 'Paciente não encontrado.' })
    }

    await bouncer.with(PatientPolicy).authorize('view', patient)

    if (isSecretary) {
      const serialized = patient.serialize()
      serialized.notes = null
      return serialized
    }

    return patient
  }

  /**
   * Get paginated evolutions / appointments for a patient with status filter (all, pending, completed).
   */
  async evolutions({ auth, params, request, response }: HttpContext) {
    const user = auth.getUserOrFail()

    // Secretária não tem acesso ao módulo de evoluções
    if (user.role === 'secretary') {
      return response.forbidden({ error: 'Secretárias não têm permissão para acessar o módulo de evoluções.' })
    }

    const patientId = params.id
    const page = Number(request.input('page', 1)) || 1
    const limit = Number(request.input('limit', 5)) || 5
    const status = String(request.input('status', 'all')).toLowerCase() // 'all' | 'pending' | 'completed'

    const patientQuery = Patient.query()
      .select('id', 'name', 'phone', 'cpf', 'user_id')
      .where('id', patientId)
      .preload('user', (uQuery) => uQuery.select('id', 'full_name', 'crefito'))
    this.applyScope(patientQuery, user)
    const patient = await patientQuery.first()

    if (!patient) {
      return response.notFound({ error: 'Paciente não encontrado.' })
    }

    const completedCondition = (q: any) => {
      q.where((sub: any) => {
        sub.whereNotNull('notes')
          .whereRaw("LENGTH(TRIM(notes)) > 0")
          .where((nSub: any) => {
            nSub.whereRaw("notes NOT LIKE 'Sessão %'")
              .orWhereRaw("LENGTH(TRIM(notes)) > 40")
          })
      }).orWhere((sub: any) => {
        sub.whereNotNull('images')
          .whereRaw("images != '[]'")
          .whereRaw("images != ''")
      })
    }

    // Get total counts
    const allCountQuery = Appointment.query().where('patient_id', patientId)
    const completedCountQuery = Appointment.query().where('patient_id', patientId).where(completedCondition)

    const [totalCountResult, completedCountResult] = await Promise.all([
      allCountQuery.count('* as total'),
      completedCountQuery.count('* as total'),
    ])

    const totalCount = Number(totalCountResult[0]?.$extras?.total || 0)
    const completedCount = Number(completedCountResult[0]?.$extras?.total || 0)
    const pendingCount = Math.max(0, totalCount - completedCount)

    // Query for paginated list (omit heavy base64 images — frontend loads them on demand via GET /appointments/:id)
    const query = Appointment.query()
      .select('id', 'patient_id', 'user_id', 'date', 'start_time', 'end_time', 'specialty', 'status', 'notes')
      .select(db.raw(`CASE WHEN images IS NOT NULL AND images != '[]' AND trim(images) != '' THEN 1 ELSE 0 END as has_images`))
      .where('patient_id', patientId)
      .preload('user', (uQuery) => uQuery.select('id', 'full_name', 'crefito'))
      .orderBy('date', 'asc')
      .orderBy('start_time', 'asc')

    if (status === 'completed') {
      query.where(completedCondition)
    } else if (status === 'pending') {
      query.whereNot(completedCondition)
    }

    const paginated = await query.paginate(page, limit)

    const isEvolutionCheck = (notes?: string | null, hasImages?: boolean) => {
      if (hasImages) return true
      if (!notes || typeof notes !== 'string' || notes.trim() === '') return false
      const clean = notes.trim()
      if (clean.startsWith('Sessão ') && (clean.includes('Recorrente') || clean.includes('Inicial') || clean.includes('Mensal') || clean.length < 40)) {
        return false
      }
      return true
    }

    return {
      patient: {
        id: patient.id,
        name: patient.name,
        fullName: patient.name,
        phone: patient.phone,
        cpf: patient.cpf,
        professionalName: patient.user?.fullName || null,
        professionalCrefito: patient.user?.crefito || null,
      },
      counts: {
        total: totalCount,
        completed: completedCount,
        pending: pendingCount,
      },
      data: paginated.all().map((a) => {
        const hasImages = Boolean(a.$extras?.has_images)
        const hasEvol = isEvolutionCheck(a.notes, hasImages)
        return {
          id: a.id,
          patientId: a.patientId,
          date: a.date ? (typeof a.date === 'string' ? a.date : a.date.toISODate()) : '',
          startTime: a.startTime,
          endTime: a.endTime,
          specialty: a.specialty,
          status: a.status,
          notes: a.notes,
          images: [],
          hasImages,
          hasEvolution: hasEvol,
          has_evolution: hasEvol,
          professionalName: a.user?.fullName || null,
          professionalCrefito: a.user?.crefito || null,
        }
      }),
      meta: paginated.getMeta(),
    }
  }

  /**
   * Create a new patient with optional recurring treatment plan.
   */
  async store({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const payload = await request.validateUsing(createPatientValidator)
    const templateId = request.input('templateId')
    const schedulePlan = request.input('schedulePlan')
    const sessionRateRaw = request.input('sessionRate') ?? request.input('session_rate') ?? payload.sessionRate ?? payload.session_rate ?? 0
    const sessionRate = Number(sessionRateRaw) || 0

    // Check if CPF is already registered
    const existing = await Patient.query().where('cpf', payload.cpf).first()
    if (existing) {
      return response.badRequest({ error: 'Já existe um paciente cadastrado com este CPF.' })
    }

    // Convert birthdate string to DateTime object
    const birthdate = DateTime.fromISO(payload.birthdate)

    const maritalStatus = request.input('maritalStatus') ?? request.input('marital_status') ?? payload.maritalStatus ?? payload.marital_status ?? null
    const emergencyContact = request.input('emergencyContact') ?? request.input('emergency_contact') ?? payload.emergencyContact ?? payload.emergency_contact ?? null

    const assignedUserId =
      user.role === 'physiotherapist'
        ? user.id
        : request.input('userId')
        ? Number(request.input('userId'))
        : user.id

    // Validação multi-tenant do profissional responsável
    if (user.role !== 'superadmin' && assignedUserId !== user.id) {
      const targetUser = await User.find(assignedUserId)
      if (!targetUser || !user.companyId || targetUser.companyId !== user.companyId) {
        return response.forbidden({ error: 'Profissional inválido ou pertencente a outra clínica.' })
      }
    }

    if (templateId && !(await TenantGuardService.canAccessTemplate(templateId, user))) {
      return response.forbidden({
        error: 'Ficha técnica inválida ou pertencente a outra clínica.',
        message: 'Ficha técnica inválida ou pertencente a outra clínica.',
      })
    }

    const patient = await Patient.create({
      userId: assignedUserId,
      companyId: user.companyId || null,
      name: payload.name,
      cpf: payload.cpf,
      templateId: templateId ? Number(templateId) : null,
      birthdate,
      gender: payload.gender,
      phone: payload.phone,
      email: payload.email || null,
      notes: payload.notes || null,
      sessionRate,
      maritalStatus,
      emergencyContact,
    })

    // Process recurring appointment schedule plan if provided
    if (schedulePlan) {
      try {
        await this.generateRecurringAppointments(patient, schedulePlan, assignedUserId, user)
      } catch (err: any) {
        return response.badRequest({ error: err.message })
      }
    }

    await patient.load('template')
    await patient.load('appointments', (aQuery) => aQuery.orderBy('date', 'asc').orderBy('start_time', 'asc'))
    await patient.load('user', (u) => u.select('id', 'full_name', 'email'))

    return response.created(patient)
  }

  /**
   * Helper method to generate recurring appointments and pending financial records.
   */
  private async generateRecurringAppointments(
    patient: Patient,
    schedulePlan: any,
    targetUserId: number,
    currentUser: any
  ) {
    if (
      !schedulePlan ||
      !Array.isArray(schedulePlan.slots) ||
      schedulePlan.slots.length === 0 ||
      !schedulePlan.startDate
    ) {
      return
    }

    const totalSessions = Number(schedulePlan.totalSessions) || 0
    if (totalSessions <= 0) return

    const startDate = DateTime.fromISO(schedulePlan.startDate)
    if (!startDate.isValid) return

    const endDate = schedulePlan.endDate ? DateTime.fromISO(schedulePlan.endDate) : null

    const specialty = schedulePlan.specialty || 'Atendimento Fisioterapêutico'
    const planTemplateId = schedulePlan.templateId ? Number(schedulePlan.templateId) : patient.templateId

    const slotsByWeekday: { [key: number]: { startTime: string; endTime: string } } = {}
    for (const slot of schedulePlan.slots) {
      const rawDay = slot.dayOfWeek ?? slot.weekday ?? slot.day ?? slot.day_of_week
      if (rawDay === undefined || rawDay === null) continue
      const numDay = Number(rawDay)
      const luxonDay = numDay === 0 ? 7 : numDay

      if (slot.enabled === false) continue

      if (slot.startTime && slot.endTime) {
        slotsByWeekday[luxonDay] = {
          startTime: slot.startTime,
          endTime: slot.endTime,
        }
      }
    }

    if (Object.keys(slotsByWeekday).length === 0) return

    // Limpeza inteligente de transição de plano:
    // Se o paciente já possui agendamentos futuros PENDENTES a partir da data de início informada (startDate),
    // removemos apenas os agendamentos que ainda não foram atendidos (status pendente e sem evolução clínica)
    // junto com seus respectivos lançamentos financeiros pendentes.
    // Todos os atendimentos anteriores ou já finalizados continuam 100% PRESERVADOS e intocáveis!
    const futurePendingApps = await Appointment.query()
      .where('patient_id', patient.id)
      .where('date', '>=', startDate.toISODate()!)
      .where('status', 'pendente')

    const appsToRemove = futurePendingApps.filter((app) => {
      const hasNotes = app.notes && app.notes.trim().length > 0 && !app.notes.trim().startsWith('Sessão ')
      const hasImages = Array.isArray(app.images) && app.images.length > 0
      return !hasNotes && !hasImages
    })

    if (appsToRemove.length > 0) {
      const idsToRemove = appsToRemove.map((a) => a.id)
      await FinancialRecord.query()
        .whereIn('appointment_id', idsToRemove)
        .where('status', 'pendente')
        .delete()
      await Appointment.query().whereIn('id', idsToRemove).delete()
    }

    const appointmentsToCreate: any[] = []
    const conflicts: { date: string; time: string; patientName: string }[] = []
    let currentDate = startDate
    let sessionsCount = 0
    let daysChecked = 0
    const MAX_DAYS = 365

    while (
      sessionsCount < totalSessions &&
      daysChecked < MAX_DAYS &&
      (!endDate || currentDate <= endDate)
    ) {
      const luxonWeekday = currentDate.weekday // 1 = Mon ... 7 = Sun
      const slot = slotsByWeekday[luxonWeekday]

      if (slot) {
        const dateIso = currentDate.toISODate()!
        const existingAppointments = await Appointment.query()
          .where('user_id', targetUserId)
          .where('date', dateIso)
          .whereNotIn('status', ['cancelado', 'desmarcado', 'ausente'])
          .preload('patient')

        let conflictingApp: Appointment | null = null
        for (const app of existingAppointments) {
          if (checkTimeOverlap(slot.startTime, slot.endTime, app.startTime, app.endTime)) {
            conflictingApp = app
            break
          }
        }

        if (conflictingApp) {
          const patientName = conflictingApp.patient?.fullName || conflictingApp.patient?.name || 'outro paciente'
          conflicts.push({
            date: currentDate.toFormat('dd/MM/yyyy'),
            time: `${slot.startTime} - ${slot.endTime}`,
            patientName,
          })
        } else {
          appointmentsToCreate.push({
            userId: targetUserId,
            companyId: patient.companyId || currentUser.companyId || null,
            patientId: patient.id,
            templateId: planTemplateId || null,
            specialty,
            date: currentDate,
            startTime: slot.startTime,
            endTime: slot.endTime,
            status: 'pendente',
          })
          sessionsCount++
        }
      }
      currentDate = currentDate.plus({ days: 1 })
      daysChecked++
    }

    if (conflicts.length > 0) {
      const details = conflicts.slice(0, 3).map((c) => `${c.date} (${c.time}) com ${c.patientName}`).join(', ')
      const extra = conflicts.length > 3 ? ` e mais ${conflicts.length - 3} data(s)` : ''
      throw new Error(`Conflito de Horário: Já existem atendimentos agendados para este profissional em: ${details}${extra}. Não é permitido sobrepor agendamentos.`)
    }

    if (sessionsCount < totalSessions) {
      const limitText = endDate && endDate.isValid ? ` até ${endDate.toFormat('dd/MM/yyyy')}` : ''
      throw new Error(`Não foi possível agendar todas as ${totalSessions} sessões no período solicitado${limitText}. Foram encontradas apenas ${sessionsCount} datas disponíveis para os dias da semana selecionados.`)
    }

    if (appointmentsToCreate.length > 0) {
      const createdApps = await Appointment.createMany(appointmentsToCreate)
      const sessionRate = Number(patient.sessionRate || 0)
      const patientName = patient.fullName || patient.name || 'Paciente'

      const financialRecordsToCreate = createdApps.map((app) => ({
        userId: targetUserId,
        companyId: patient.companyId || currentUser.companyId || null,
        patientId: patient.id,
        appointmentId: app.id,
        title: `Atendimento - ${patientName}`,
        amount: sessionRate,
        type: 'receita' as const,
        status: 'pendente' as const,
        paymentMethod: 'pix',
        date: app.date,
        paidAt: null,
      }))

      if (financialRecordsToCreate.length > 0) {
        await FinancialRecord.createMany(financialRecordsToCreate)
      }
    }
  }

  /**
   * Update patient details.
   */
  async update({ auth, params, request, response, bouncer }: HttpContext) {
    const user = auth.getUserOrFail()
    const query = Patient.query().where('id', params.id)
    this.applyScope(query, user)
    const patient = await query.first()

    if (!patient) {
      return response.notFound({ error: 'Paciente não encontrado.' })
    }

    await bouncer.with(PatientPolicy).authorize('edit', patient)

    const payload = await request.validateUsing(updatePatientValidator)
    const templateId = request.input('templateId')
    const sessionRateRaw = request.input('sessionRate') ?? request.input('session_rate') ?? payload.sessionRate ?? payload.session_rate
    const maritalStatus = request.input('maritalStatus') ?? request.input('marital_status') ?? payload.maritalStatus ?? payload.marital_status
    const emergencyContact = request.input('emergencyContact') ?? request.input('emergency_contact') ?? payload.emergencyContact ?? payload.emergency_contact
    const assignedUserId = request.input('userId')
    const schedulePlan = request.input('schedulePlan')

    if (payload.cpf && payload.cpf !== patient.cpf) {
      const existing = await Patient.query().where('cpf', payload.cpf).whereNot('id', patient.id).first()
      if (existing) {
        return response.badRequest({ error: 'Já existe um paciente cadastrado com este CPF.' })
      }
      patient.cpf = payload.cpf
    }

    if (payload.name) patient.name = payload.name
    if (payload.birthdate) patient.birthdate = DateTime.fromISO(payload.birthdate)
    if (payload.gender) patient.gender = payload.gender
    if (payload.phone) patient.phone = payload.phone
    if (payload.email !== undefined) patient.email = payload.email || null
    if (payload.notes !== undefined && user.role !== 'secretary') {
      patient.notes = payload.notes || null
    }

    if (sessionRateRaw !== undefined && (user.role === 'superadmin' || user.role === 'clinic_admin')) {
      const newRate = Number(sessionRateRaw) || 0
      patient.sessionRate = newRate
      // Atualiza lançamentos financeiros pendentes futuros com o novo valor da sessão
      await FinancialRecord.query()
        .where('patient_id', patient.id)
        .where('status', 'pendente')
        .update({ amount: newRate })
    }

    if (maritalStatus !== undefined) patient.maritalStatus = maritalStatus || null
    if (emergencyContact !== undefined) patient.emergencyContact = emergencyContact || null
    if (templateId !== undefined) {
      if (templateId && !(await TenantGuardService.canAccessTemplate(templateId, user))) {
        return response.forbidden({
          error: 'Ficha técnica inválida ou pertencente a outra clínica.',
          message: 'Ficha técnica inválida ou pertencente a outra clínica.',
        })
      }
      patient.templateId = templateId ? Number(templateId) : null
    }

    if (assignedUserId && (user.role === 'superadmin' || user.role === 'clinic_admin' || user.role === 'secretary')) {
      const newUserId = Number(assignedUserId)
      if (user.role !== 'superadmin' && newUserId !== user.id) {
        const targetUser = await User.find(newUserId)
        if (!targetUser || !user.companyId || targetUser.companyId !== user.companyId) {
          return response.forbidden({ error: 'Profissional inválido ou pertencente a outra clínica.' })
        }
      }
      if (patient.userId !== newUserId) {
        patient.userId = newUserId
        // Sincroniza profissional nos atendimentos futuros pendentes e seus registros financeiros
        const todayIso = DateTime.now().toISODate()!
        const pendingAppointments = await Appointment.query()
          .where('patient_id', patient.id)
          .where('status', 'pendente')
          .where('date', '>=', todayIso)

        if (pendingAppointments.length > 0) {
          const appIds = pendingAppointments.map((a) => a.id)
          await Appointment.query().whereIn('id', appIds).update({ userId: newUserId })
          await FinancialRecord.query().whereIn('appointment_id', appIds).where('status', 'pendente').update({ userId: newUserId })
        }
      }
    }

    await patient.save()

    // Handle recurring schedule plan if provided in update
    if (schedulePlan) {
      const targetUserId = (assignedUserId && (user.role === 'superadmin' || user.role === 'clinic_admin' || user.role === 'secretary'))
        ? Number(assignedUserId)
        : (patient.userId || user.id)

      try {
        await this.generateRecurringAppointments(patient, schedulePlan, targetUserId, user)
      } catch (err: any) {
        return response.badRequest({ error: err.message })
      }
    }

    await patient.load('template')
    await patient.load('appointments', (aQuery) => aQuery.orderBy('date', 'asc').orderBy('start_time', 'asc'))
    await patient.load('user', (u) => u.select('id', 'full_name', 'email'))

    return patient
  }

  /**
   * Delete a patient.
   */
  async destroy({ auth, params, response, bouncer }: HttpContext) {
    const user = auth.getUserOrFail()

    // Secretary cannot delete patients
    if (user.role === 'secretary') {
      return response.forbidden({ error: 'Secretárias não têm permissão para excluir pacientes.' })
    }

    const query = Patient.query().where('id', params.id)
    this.applyScope(query, user)
    const patient = await query.first()

    if (!patient) {
      return response.notFound({ error: 'Paciente não encontrado.' })
    }

    await bouncer.with(PatientPolicy).authorize('delete', patient)

    await AuditService.log({
      userId: user.id,
      companyId: user.companyId,
      action: 'DELETE',
      tableName: 'patients',
      recordId: patient.id,
      oldData: { name: patient.name, cpf: patient.cpf },
    })

    await patient.delete()
    return response.noContent()
  }

  /**
   * Get birthday notifications and patient list.
   */
  async birthdays({ auth }: HttpContext) {
    const user = auth.getUserOrFail()
    const query = Patient.query()
      .select('id', 'name', 'birthdate', 'phone')
      .whereNotNull('birthdate')
    this.applyScope(query, user)
    const patients = await query

    const today = DateTime.local()
    const currentMonth = today.month
    const currentDay = today.day

    const todayBirthdays: any[] = []
    const monthBirthdays: any[] = []
    const allBirthdays: any[] = []

    for (const patient of patients) {
      if (!patient.birthdate) continue

      const bdate = patient.birthdate
      const isToday = bdate.month === currentMonth && bdate.day === currentDay
      const isThisMonth = bdate.month === currentMonth

      let ageToComplete = today.year - bdate.year
      if (today.month < bdate.month || (today.month === bdate.month && today.day < bdate.day)) {
        ageToComplete -= 1
      }

      const pData = {
        id: patient.id,
        name: patient.name,
        birthdate: bdate.toISODate(),
        phone: patient.phone,
        isToday,
        isThisMonth,
        ageToComplete,
        day: bdate.day,
        month: bdate.month,
      }

      if (isToday) {
        todayBirthdays.push(pData)
      }
      if (isThisMonth) {
        monthBirthdays.push(pData)
      }
      allBirthdays.push(pData)
    }

    return {
      today: todayBirthdays,
      month: monthBirthdays,
      all: allBirthdays,
      countToday: todayBirthdays.length,
    }
  }
}
