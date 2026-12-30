import type { HttpContext } from '@adonisjs/core/http'
import Appointment from '#models/appointment'
import Patient from '#models/patient'
import User from '#models/user'
import FinancialRecord from '#models/financial_record'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import AppointmentPolicy from '#policies/appointment_policy'
import AuditService from '#services/audit_service'
import NotificationService from '#services/notification_service'
import TenantGuardService from '#services/tenant_guard_service'

function checkTimeOverlap(startA: string, endA: string, startB: string, endB: string): boolean {
  const eA = endA && endA > startA ? endA : startA
  const eB = endB && endB > startB ? endB : startB
  if (startA === startB) return true
  return startA < eB && eA > startB
}

export default class AppointmentsController {
  /**
   * Helper method to sync financial record for an appointment.
   */
  private async syncFinancialRecord(appointment: Appointment, status: string, user: any) {
    const patient = appointment.patient || (await Patient.find(appointment.patientId))
    const sessionRate = patient ? Number(patient.sessionRate || 0) : 0
    const patientName = patient ? (patient.fullName || patient.name) : 'Paciente'

    let financialRecord = await FinancialRecord.query()
      .where('appointment_id', appointment.id)
      .first()

    const isBaixadoStatus = status === 'finalizado' || status === 'confirmado'
    const isCanceledStatus = status === 'cancelado' || status === 'desmarcado' || status === 'ausente'

    if (isCanceledStatus) {
      if (financialRecord) {
        financialRecord.status = 'cancelado'
        financialRecord.paidAt = null
        if (appointment.userId) financialRecord.userId = appointment.userId
        await financialRecord.save()
      } else {
        await FinancialRecord.create({
          userId: appointment.userId || user.id,
          companyId: user.companyId || null,
          patientId: appointment.patientId,
          appointmentId: appointment.id,
          title: `Atendimento - ${patientName}`,
          amount: sessionRate,
          type: 'receita',
          status: 'cancelado',
          paymentMethod: 'pix',
          date: appointment.date,
          paidAt: null,
        })
      }
    } else if (isBaixadoStatus) {
      if (!financialRecord) {
        await FinancialRecord.create({
          userId: appointment.userId || user.id,
          companyId: user.companyId || null,
          patientId: appointment.patientId,
          appointmentId: appointment.id,
          title: `Atendimento - ${patientName}`,
          amount: sessionRate,
          type: 'receita',
          status: 'baixado',
          paymentMethod: 'pix',
          date: appointment.date,
          paidAt: DateTime.now(),
        })
      } else {
        financialRecord.status = 'baixado'
        if (sessionRate > 0) financialRecord.amount = sessionRate
        financialRecord.date = appointment.date
        if (appointment.userId) financialRecord.userId = appointment.userId
        financialRecord.paidAt = financialRecord.paidAt || DateTime.now()
        await financialRecord.save()
      }
    } else {
      // Status pendente, agendado ou em_atendimento
      if (!financialRecord) {
        await FinancialRecord.create({
          userId: appointment.userId || user.id,
          companyId: user.companyId || null,
          patientId: appointment.patientId,
          appointmentId: appointment.id,
          title: `Atendimento - ${patientName}`,
          amount: sessionRate,
          type: 'receita',
          status: 'pendente',
          paymentMethod: 'pix',
          date: appointment.date,
          paidAt: null,
        })
      } else {
        financialRecord.status = 'pendente'
        if (sessionRate > 0) financialRecord.amount = sessionRate
        financialRecord.date = appointment.date
        if (appointment.userId) financialRecord.userId = appointment.userId
        financialRecord.paidAt = null
        await financialRecord.save()
      }
    }
  }

  private applyScope(query: any, user: any) {
    if (user.role === 'superadmin') {
      return query
    }
    if (user.role === 'clinic_admin' || user.role === 'secretary') {
      if (user.companyId) {
        return query.where((q: any) => {
          q.where('appointments.company_id', user.companyId).orWhere('appointments.user_id', user.id)
        })
      }
      return query.where('appointments.user_id', user.id)
    }
    // physiotherapist
    return query.where('appointments.user_id', user.id)
  }

  async index({ auth, request }: HttpContext) {
    const user = auth.getUserOrFail()
    const dateStr = request.input('date') // Format YYYY-MM-DD
    const startDate = request.input('start_date')
    const endDate = request.input('end_date')
    const filterUserId = request.input('userId')
    const rawLimit = Number(request.input('limit', 500)) || 500
    const limit = Math.min(Math.max(1, rawLimit), 1000) // Teto máximo de segurança contra OOM


    const query = Appointment.query()
      .leftJoin('patients', 'appointments.patient_id', 'patients.id')
      .leftJoin('users', 'appointments.user_id', 'users.id')
      .select(
        'appointments.id',
        'appointments.patient_id',
        'appointments.template_id',
        'appointments.specialty',
        'appointments.date',
        'appointments.start_time',
        'appointments.status',
        'patients.name as patient_name',
        'patients.phone as patient_phone',
        'users.full_name as physio_name'
      )
      .select(
        db.raw(
          `CASE WHEN (appointments.notes IS NOT NULL AND trim(appointments.notes) != '' AND (appointments.notes NOT LIKE 'Sessão %' OR length(trim(appointments.notes)) > 40)) OR (appointments.images IS NOT NULL AND appointments.images != '[]' AND trim(appointments.images) != '') THEN 1 ELSE 0 END as has_evolution`
        )
      )

    this.applyScope(query, user)

    if (filterUserId) {
      query.where('appointments.user_id', filterUserId)
    }

    if (startDate && endDate) {
      query.whereBetween('date', [startDate, endDate])
    } else if (dateStr) {
      query.where('date', dateStr)
    }

    const page = Math.max(1, Number(request.input('page', 1)) || 1)
    const appointmentsData = await query.orderBy('date', 'asc').orderBy('start_time', 'asc').paginate(page, limit)

    
    const mapped = appointmentsData.all().map(app => {
      const serialized = app.serialize()
      const hasEvol = Boolean(app.$extras.has_evolution)
      serialized.has_evolution = hasEvol
      serialized.hasEvolution = hasEvol
      serialized.patientName = app.$extras.patient_name
      serialized.patientPhone = app.$extras.patient_phone
      serialized.physioName = app.$extras.physio_name
      return serialized
    })

    return {
      meta: appointmentsData.getMeta(),
      data: mapped
    }
  }

  /**
   * Get details of a single appointment.
   */
  async show({ auth, params, response, bouncer }: HttpContext) {
    const user = auth.getUserOrFail()
    const isSecretary = user.role === 'secretary'

    const query = Appointment.query()
      .where('appointments.id', params.id)
      .preload('user', (u) => u.select('id', 'full_name'))
      .preload('patient', (pQuery) => {
        pQuery
          .select('id', 'name', 'phone', 'user_id')
          .preload('user', (u) => u.select('id', 'full_name'))
      })

    if (!isSecretary) {
      query.preload('financialRecord', (fQuery) =>
        fQuery.select('id', 'appointment_id', 'status', 'paid_at')
      )
    }

    this.applyScope(query, user)

    const appointment = await query.first()

    if (!appointment) {
      return response.notFound({ error: 'Agendamento não encontrado.' })
    }

    await bouncer.with(AppointmentPolicy).authorize('view', appointment)

    const hasNotes =
      !!appointment.notes &&
      appointment.notes.trim() !== '' &&
      (!appointment.notes.startsWith('Sessão ') || appointment.notes.trim().length > 40)
    const hasImages = Array.isArray(appointment.images) && appointment.images.length > 0
    const hasEvolution = hasNotes || hasImages
    const serialized = appointment.serialize()
    serialized.has_evolution = hasEvolution
    serialized.hasEvolution = hasEvolution

    if (isSecretary) {
      serialized.notes = null
      serialized.images = []
      serialized.financialRecord = null
    }

    const physioName =
      appointment.user?.fullName ||
      (appointment.user as any)?.full_name ||
      appointment.patient?.user?.fullName ||
      (appointment.patient?.user as any)?.full_name ||
      null

    serialized.physioName = physioName
    serialized.physio_name = physioName

    return response.ok(serialized)
  }

  /**
   * Create a new appointment.
   */
  async store({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const patientId = request.input('patientId')
    const templateId = request.input('templateId')
    const specialty = request.input('specialty') || request.input('type') || 'Atendimento Fisioterapêutico'
    const dateStr = request.input('date') // YYYY-MM-DD
    const startTime = request.input('startTime') || request.input('time')
    let endTime = request.input('endTime')
    if (!endTime && startTime) {
      const parsedStart = DateTime.fromFormat(startTime, 'HH:mm')
      endTime = parsedStart.isValid ? parsedStart.plus({ hours: 1 }).toFormat('HH:mm') : '15:00'
    }
    const isSecretary = user.role === 'secretary'
    const notes = isSecretary ? null : request.input('notes')
    const images = isSecretary ? [] : request.input('images')
    const initialStatus = request.input('status', 'pendente')
    const assignedUserId =
      user.role === 'physiotherapist'
        ? user.id
        : request.input('userId')
        ? Number(request.input('userId'))
        : user.id

    // Validação multi-tenant do profissional atribuído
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

    // Validation
    if (!patientId || !dateStr || !startTime) {
      return response.badRequest({ error: 'Todos os campos obrigatórios devem ser preenchidos.' })
    }

    // Verify patient access strictly by RBAC (physiotherapist only accesses own patients)
    const pQuery = Patient.query().where('id', patientId)
    if (user.role === 'superadmin') {
      // access all
    } else if ((user.role === 'clinic_admin' || user.role === 'secretary') && user.companyId) {
      const cId = user.companyId
      pQuery.where((q) => q.where('company_id', cId).orWhere('user_id', user.id))
    } else {
      pQuery.where('user_id', user.id)
    }
    const patient = await pQuery.first()

    if (!patient) {
      return response.notFound({ error: 'Paciente não encontrado ou não acessível por este usuário.' })
    }

    // Parse date
    const date = DateTime.fromISO(dateStr)

    // Check for schedule time collision for the assigned professional
    const existingAppointments = await Appointment.query()
      .where('user_id', assignedUserId)
      .where('date', dateStr)
      .whereNotIn('status', ['cancelado', 'desmarcado', 'ausente'])
      .preload('patient')

    const conflict = existingAppointments.find((app) =>
      checkTimeOverlap(startTime, endTime, app.startTime, app.endTime)
    )

    if (conflict) {
      const conflictPatientName = conflict.patient?.fullName || conflict.patient?.name || 'outro paciente'
      const formattedDate = date.toFormat('dd/MM/yyyy')
      return response.badRequest({
        error: `Conflito de Horário: Já existe um atendimento para ${conflictPatientName} no dia ${formattedDate} (${conflict.startTime} - ${conflict.endTime}). Não é permitido agendar mais de um paciente no mesmo dia e horário.`
      })
    }

    const appointment = await Appointment.create({
      userId: assignedUserId,
      companyId: user.companyId || patient.companyId || null,
      patientId,
      templateId: templateId ? Number(templateId) : null,
      specialty,
      date,
      startTime,
      endTime,
      status: initialStatus as any,
      notes: notes || null,
      images: images && Array.isArray(images) ? images : (images ? [images] : []),
    })

    // Sync financial record for the created appointment
    await this.syncFinancialRecord(appointment, appointment.status, user)

    // Preload patient and template info before returning
    await appointment.load('patient')
    await appointment.load('template')
    await appointment.load('user', (u) => u.select('id', 'full_name', 'email'))

    if (appointment.userId && appointment.userId !== user.id) {
      await NotificationService.notifyAppointmentAssigned({
        companyId: appointment.companyId || user.companyId || null,
        assignedUserId: appointment.userId,
        actorUserId: user.id,
        actorName: user.fullName || user.email || 'Equipe',
        patientName: appointment.patient?.fullName || appointment.patient?.name || 'Paciente',
        dateStr: typeof date === 'string' ? date : date.toISODate() || '',
        startTime: appointment.startTime,
        appointmentId: appointment.id,
      })
    }

    return response.created(appointment)
  }

  /**
   * Update an appointment status or other details.
   */
  async update({ auth, params, request, response, bouncer }: HttpContext) {
    const user = auth.getUserOrFail()

    const query = Appointment.query().where('appointments.id', params.id)
    this.applyScope(query, user)
    const appointment = await query.first()

    if (!appointment) {
      return response.notFound({ error: 'Agendamento não encontrado.' })
    }

    await bouncer.with(AppointmentPolicy).authorize('edit', appointment)

    const { status, date, startTime, endTime, notes, images, specialty, templateId, userId } = request.only([
      'status',
      'date',
      'startTime',
      'endTime',
      'notes',
      'images',
      'specialty',
      'templateId',
      'userId',
    ])

    const targetUserId = userId ? Number(userId) : appointment.userId

    // Validação multi-tenant do profissional atribuído na atualização
    if (user.role !== 'superadmin' && userId && targetUserId !== appointment.userId && targetUserId !== user.id) {
      const targetUser = await User.find(targetUserId)
      if (!targetUser || !user.companyId || targetUser.companyId !== user.companyId) {
        return response.forbidden({ error: 'Profissional inválido ou pertencente a outra clínica.' })
      }
    }

    // Bloqueio: não alterar data ou horário de atendimento já finalizado
    if (appointment.status === 'finalizado') {
      const isDateChanged = date && date !== appointment.date.toISODate()
      const isTimeChanged = startTime && startTime !== appointment.startTime
      if (isDateChanged || isTimeChanged) {
        return response.badRequest({
          error: 'Não é permitido alterar a data ou o horário de um atendimento que já foi finalizado/realizado.'
        })
      }
    }

    // Check conflict if date or time changed
    if ((date && date !== appointment.date.toISODate()) || (startTime && startTime !== appointment.startTime) || (userId && Number(userId) !== appointment.userId)) {
      const targetDate = date || appointment.date.toISODate()!
      const targetStart = startTime || appointment.startTime
      const targetEnd = endTime || appointment.endTime

      const conflicts = await Appointment.query()
        .where('user_id', targetUserId)
        .where('date', targetDate)
        .whereNot('id', appointment.id)
        .whereNotIn('status', ['cancelado', 'desmarcado', 'ausente'])
        .preload('patient')

      const conflict = conflicts.find((app) =>
        checkTimeOverlap(targetStart, targetEnd, app.startTime, app.endTime)
      )

      if (conflict) {
        const conflictPatientName = conflict.patient?.fullName || conflict.patient?.name || 'outro paciente'
        return response.badRequest({
          error: `Conflito de Horário: Já existe um atendimento para ${conflictPatientName} neste dia e horário (${conflict.startTime} - ${conflict.endTime}).`
        })
      }
    }

    if (templateId !== undefined && templateId && !(await TenantGuardService.canAccessTemplate(templateId, user))) {
      return response.forbidden({
        error: 'Ficha técnica inválida ou pertencente a outra clínica.',
        message: 'Ficha técnica inválida ou pertencente a outra clínica.',
      })
    }

    if (status) appointment.status = status
    if (date) appointment.date = DateTime.fromISO(date)
    if (startTime) appointment.startTime = startTime
    if (endTime) appointment.endTime = endTime
    if (user.role !== 'secretary') {
      if (notes !== undefined) appointment.notes = notes
      if (images !== undefined) appointment.images = images
    }
    if (specialty) appointment.specialty = specialty
    if (templateId !== undefined) appointment.templateId = templateId ? Number(templateId) : null
    if (userId && (user.role === 'superadmin' || user.role === 'clinic_admin' || user.role === 'secretary')) {
      appointment.userId = Number(userId)
    }

    await appointment.save()

    // Sync financial record if status, date or notes changed
    await this.syncFinancialRecord(appointment, appointment.status, user)

    await appointment.load('patient')
    await appointment.load('template')
    await appointment.load('user', (u) => u.select('id', 'full_name', 'email'))
    await appointment.load('financialRecord')

    return response.ok(appointment)
  }

  /**
   * Baixa rápida de atendimento
   */
  async baixa({ auth, params, request, response, bouncer }: HttpContext) {
    const user = auth.getUserOrFail()

    const query = Appointment.query().where('appointments.id', params.id)
    this.applyScope(query, user)
    const appointment = await query.first()

    if (!appointment) {
      return response.notFound({ error: 'Agendamento não encontrado.' })
    }

    await bouncer.with(AppointmentPolicy).authorize('edit', appointment)

    const { paymentMethod, amount } = request.only(['paymentMethod', 'amount'])
    appointment.status = 'finalizado'
    await appointment.save()

    const patient = await Patient.find(appointment.patientId)
    const patientName = patient ? (patient.fullName || patient.name) : 'Paciente'
    const canOverrideAmount = user.role === 'superadmin' || user.role === 'clinic_admin'
    const finalAmount =
      canOverrideAmount && amount !== undefined && amount !== null && Number(amount) > 0
        ? Number(amount)
        : patient
        ? Number(patient.sessionRate || 0)
        : 0

    let financialRecord = await FinancialRecord.query()
      .where('appointment_id', appointment.id)
      .first()

    if (!financialRecord) {
      financialRecord = await FinancialRecord.create({
        userId: appointment.userId || user.id,
        companyId: user.companyId || null,
        patientId: appointment.patientId,
        appointmentId: appointment.id,
        title: `Atendimento - ${patientName}`,
        amount: finalAmount,
        type: 'receita',
        status: 'baixado',
        paymentMethod: paymentMethod || 'pix',
        date: appointment.date,
        paidAt: DateTime.now(),
      })
    } else {
      financialRecord.status = 'baixado'
      if (finalAmount > 0) financialRecord.amount = finalAmount
      if (paymentMethod) financialRecord.paymentMethod = paymentMethod
      if (appointment.userId) financialRecord.userId = appointment.userId
      financialRecord.paidAt = financialRecord.paidAt || DateTime.now()
      await financialRecord.save()
    }

    await appointment.load('patient')
    await appointment.load('template')
    await appointment.load('financialRecord')

    await AuditService.log({
      userId: user.id,
      companyId: financialRecord.companyId || user.companyId || null,
      action: 'UPDATE',
      tableName: 'financial_records',
      recordId: financialRecord.id,
      newData: {
        status: financialRecord.status,
        paidAt: financialRecord.paidAt ? financialRecord.paidAt.toISO() : null,
        amount: financialRecord.amount,
        title: financialRecord.title,
        appointmentId: appointment.id,
        event: 'APPOINTMENT_BAIXA',
      },
    })

    return response.ok({
      message: 'Atendimento e financeiro baixados com sucesso!',
      appointment,
      financialRecord,
    })
  }

  /**
   * Delete an appointment.
   */
  async destroy({ auth, params, response, bouncer }: HttpContext) {
    const user = auth.getUserOrFail()

    const query = Appointment.query().where('appointments.id', params.id)
    this.applyScope(query, user)
    const appointment = await query.first()

    if (!appointment) {
      return response.notFound({ error: 'Agendamento não encontrado.' })
    }

    await bouncer.with(AppointmentPolicy).authorize('delete', appointment)

    // Bloqueio 1: Atendimento marcado como atendido / finalizado
    if (appointment.status === 'finalizado') {
      return response.badRequest({
        error: 'Não é permitido excluir um atendimento que já foi marcado como realizado/atendido. Se necessário, altere seu status para cancelado ou registre uma justificativa.'
      })
    }

    // Bloqueio 2: Atendimento com registro clínico (anotações de prontuário ou fotos)
    const hasNotes = appointment.notes && appointment.notes.trim().length > 0 && !appointment.notes.trim().startsWith('Sessão ')
    const hasImages = Array.isArray(appointment.images) && appointment.images.length > 0
    if (hasNotes || hasImages) {
      return response.badRequest({
        error: 'Este atendimento possui registros de evolução clínica ou imagens anexadas no prontuário. Por segurança médica e legal, ele não pode ser excluído.'
      })
    }

    // Bloqueio 3: Lançamento financeiro já baixado / pago
    const financialRecord = await FinancialRecord.query().where('appointment_id', appointment.id).first()
    if (financialRecord && financialRecord.status === 'baixado') {
      return response.badRequest({
        error: 'Não é permitido excluir este agendamento pois o lançamento financeiro vinculado já foi quitado/baixado. Faça o estorno financeiro antes se necessário.'
      })
    }

    // Se passou pelas validações, é um agendamento pendente: exclui o lançamento financeiro pendente e o agendamento
    if (financialRecord) {
      await financialRecord.delete()
    }

    await appointment.delete()
    return response.noContent()
  }
}
