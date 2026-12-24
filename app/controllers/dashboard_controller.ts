import type { HttpContext } from '@adonisjs/core/http'
import Patient from '#models/patient'
import Appointment from '#models/appointment'
import PatientFormRecord from '#models/patient_form_record'
import Evaluation from '#models/evaluation'
import Company from '#models/company'
import { DateTime } from 'luxon'

export default class DashboardController {
  private applyScope(query: any, user: any, tablePrefix = '') {
    if (user.role === 'superadmin') {
      return query
    }
    const prefix = tablePrefix ? `${tablePrefix}.` : ''

    if (user.role === 'clinic_admin' || user.role === 'secretary') {
      if (user.companyId) {
        return query.where((q: any) => {
          q.where(`${prefix}company_id`, user.companyId).orWhere(`${prefix}user_id`, user.id)
        })
      }
      return query.where(`${prefix}user_id`, user.id)
    }

    // physiotherapist
    return query.where(`${prefix}user_id`, user.id)
  }

  async metrics({ auth }: HttpContext) {
    const user = auth.getUserOrFail()
    const now = DateTime.local()
    const currentMonth = now.month
    const currentDay = now.day
    const todayStr = now.toISODate()!
    const monthStartStr = now.startOf('month').toISODate()!
    const monthEndStr = now.endOf('month').toISODate()!

    // 1. Total Patients (all-time)
    const patientsQuery = Patient.query().count('* as total')
    this.applyScope(patientsQuery, user)
    const patientsCountRes = await patientsQuery.first()
    const totalPatients = Number(patientsCountRes?.$extras?.total || 0)

    // 2. Pending Evolutions
    const pendingEvolutionsQuery = Appointment.query()
      .select(
        'appointments.id',
        'appointments.date',
        'appointments.start_time',
        'appointments.status',
        'appointments.specialty',
        'appointments.patient_id'
      )
      .leftJoin('patients', 'appointments.patient_id', 'patients.id')
      .select('patients.name as patient_name')
      .whereRaw(`(appointments.notes IS NULL OR trim(appointments.notes) = '' OR appointments.notes LIKE 'Sessão %')`)
      .whereNotIn('appointments.status', ['cancelado', 'desmarcado', 'ausente'])
      .where((q) => {
        q.where('appointments.date', '<=', todayStr).orWhereIn('appointments.status', [
          'finalizado',
          'concluido',
          'concluído',
          'atendido',
        ])
      })
      .orderBy('appointments.date', 'desc')
      .limit(20)

    this.applyScope(pendingEvolutionsQuery, user, 'appointments')
    const pendingEvolutionsList = await pendingEvolutionsQuery

    const pendingEvolutions = pendingEvolutionsList.map((app) => ({
      id: app.id,
      patientId: app.patientId,
      patientName: app.$extras.patient_name,
      date: app.date,
      startTime: app.startTime,
      specialty: app.specialty,
      status: app.status,
      hasEvolution: false,
    }))

    // 3. Appointments logic (this month — compatible with both SQLite and PostgreSQL)
    const monthlyAppointmentsQuery = Appointment.query()
      .where('date', '>=', monthStartStr)
      .where('date', '<=', monthEndStr)

    this.applyScope(monthlyAppointmentsQuery, user)
    const monthlyApps = await monthlyAppointmentsQuery

    let pendingAppointmentsThisMonth = 0
    let completedAppointmentsMonth = 0
    let todayAppointments = 0

    // 4. Weekly Chart Data (this month)
    const daysOfWeek = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']
    const weeklyCounts = [0, 0, 0, 0, 0, 0] // index 0=Mon, 5=Sat

    for (const app of monthlyApps) {
      const st = (app.status || 'pendente').toLowerCase()
      const isConcluded = ['finalizado', 'concluido', 'concluído', 'atendido'].includes(st)
      const isCanceled = ['cancelado', 'desmarcado', 'ausente'].includes(st)

      if (!isCanceled && !isConcluded) {
        pendingAppointmentsThisMonth++
      }
      if (isConcluded) {
        completedAppointmentsMonth++
      }

      if (app.date && app.date.toISODate() === todayStr) {
        todayAppointments++
      }

      const weekday = app.date ? app.date.weekday : 0 // 1=Mon, 7=Sun
      if (weekday >= 1 && weekday <= 6) {
        weeklyCounts[weekday - 1]++
      }
    }

    const weeklyChartData = daysOfWeek.map((label, idx) => ({
      dia: label,
      atendimentos: weeklyCounts[idx],
    }))

    // 5. Recent Patients (last 5)
    const recentPatientsQuery = Patient.query()
      .select('id', 'name', 'cpf', 'phone')
      .orderBy('created_at', 'desc')
      .limit(5)
    this.applyScope(recentPatientsQuery, user)
    const recentPatients = await recentPatientsQuery

    // 6. Birthdays of the Month (portable across SQLite and PostgreSQL)
    const birthdaysQuery = Patient.query().select('id', 'name', 'birthdate').whereNotNull('birthdate')
    this.applyScope(birthdaysQuery, user)
    const allBirthdaysRows = await birthdaysQuery

    const birthdaysOfMonth = allBirthdaysRows
      .filter((p) => p.birthdate?.month === currentMonth)
      .map((p) => ({
        id: p.id,
        name: p.fullName || p.name,
        day: p.birthdate?.day,
        isToday: p.birthdate?.day === currentDay,
      }))
      .sort((a, b) => (a.day || 0) - (b.day || 0))

    // 7. Per-user Onboarding Progress (all-time, auto-completes and hides once done or dismissed)
    let onboarding = {
      hasPatient: true,
      hasAppointment: true,
      hasEvaluation: true,
      hasEvolution: true,
      hasTeamOrClinic: true,
      completedCount: 5,
      totalSteps: 5,
      allCompleted: true,
      dismissed: Boolean(user.onboardingDismissed),
      completedAt: user.onboardingCompletedAt,
      justCompleted: false,
      shouldShow: false,
    }

    if (!user.onboardingDismissed && !user.onboardingCompletedAt) {
      // Count all-time appointments in scope
      const allTimeAppsQuery = Appointment.query().count('* as total')
      this.applyScope(allTimeAppsQuery, user)
      const allTimeAppsRes = await allTimeAppsQuery.first()
      const totalAppointmentsAllTime = Number(allTimeAppsRes?.$extras?.total || 0)

      // Count all-time real evolutions (appointments with actual clinical notes)
      const evolutionsQuery = Appointment.query()
        .whereNotNull('notes')
        .whereRaw(`trim(notes) != '' AND notes NOT LIKE 'Sessão %'`)
        .count('* as total')
      this.applyScope(evolutionsQuery, user)
      const evolutionsRes = await evolutionsQuery.first()
      const totalEvolutionsAllTime = Number(evolutionsRes?.$extras?.total || 0)

      // Count all-time clinical evaluations (patient_form_records + legacy evaluations)
      const formRecordsQuery = PatientFormRecord.query()
        .leftJoin('patients', 'patient_form_records.patient_id', 'patients.id')
        .count('* as total')
      if (user.role !== 'superadmin') {
        if ((user.role === 'clinic_admin' || user.role === 'secretary') && user.companyId) {
          formRecordsQuery.where((q) => {
            q.where('patients.company_id', user.companyId!).orWhere('patient_form_records.user_id', user.id)
          })
        } else {
          formRecordsQuery.where('patient_form_records.user_id', user.id)
        }
      }
      const formRecordsRes = await formRecordsQuery.first()
      let totalEvaluationsAllTime = Number(formRecordsRes?.$extras?.total || 0)

      if (totalEvaluationsAllTime === 0) {
        const legacyEvalQuery = Evaluation.query()
          .leftJoin('patients', 'evaluations.patient_id', 'patients.id')
          .count('* as total')
        this.applyScope(legacyEvalQuery, user, 'patients')
        const legacyEvalRes = await legacyEvalQuery.first()
        totalEvaluationsAllTime += Number(legacyEvalRes?.$extras?.total || 0)
      }

      // Check clinic / team setup
      let hasTeamOrClinic = user.role === 'superadmin'
      if (!hasTeamOrClinic && user.companyId) {
        const company = await Company.find(user.companyId)
        hasTeamOrClinic = Boolean(company?.name || company?.logoUrl)
      }

      const hasPatient = totalPatients > 0
      const hasAppointment = totalAppointmentsAllTime > 0
      const hasEvaluation = totalEvaluationsAllTime > 0
      const hasEvolution = totalEvolutionsAllTime > 0

      const completedCount = [
        hasPatient,
        hasAppointment,
        hasEvaluation,
        hasEvolution,
        hasTeamOrClinic,
      ].filter(Boolean).length

      const allCompleted = completedCount === 5
      let justCompleted = false

      if (allCompleted) {
        user.onboardingCompletedAt = DateTime.local()
        await user.save()
        justCompleted = true
      }

      onboarding = {
        hasPatient,
        hasAppointment,
        hasEvaluation,
        hasEvolution,
        hasTeamOrClinic,
        completedCount,
        totalSteps: 5,
        allCompleted,
        dismissed: Boolean(user.onboardingDismissed),
        completedAt: user.onboardingCompletedAt,
        justCompleted,
        shouldShow: !allCompleted && !Boolean(user.onboardingDismissed),
      }
    }

    return {
      totalPatients,
      pendingEvolutions,
      pendingAppointmentsThisMonth,
      completedAppointmentsMonth,
      todayAppointments,
      monthlyAppointmentsTotal: monthlyApps.length,
      weeklyChartData,
      recentPatients,
      birthdaysOfMonth,
      onboarding,
    }
  }
}
