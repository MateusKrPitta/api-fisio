import type { HttpContext } from '@adonisjs/core/http'
import Patient from '#models/patient'
import Evaluation from '#models/evaluation'
import { createEvaluationValidator } from '#validators/evaluation'
import { DateTime } from 'luxon'

export default class EvaluationsController {
  private applyPatientScope(query: any, user: any) {
    if (user.role === 'superadmin') {
      return query
    }
    if (user.role === 'clinic_admin') {
      if (user.companyId) {
        return query.where((q: any) => {
          q.where('company_id', user.companyId).orWhere('user_id', user.id)
        })
      }
      return query.where('user_id', user.id)
    }
    return query.where('user_id', user.id)
  }

  /**
   * List all evaluations for a specific patient.
   */
  async index({ auth, params, response }: HttpContext) {
    const user = auth.getUserOrFail()
    if (user.role === 'secretary') {
      return response.forbidden({
        error: 'Secretárias não têm permissão para acessar avaliações clínicas.',
        message: 'Secretárias não têm permissão para acessar avaliações clínicas.',
      })
    }

    const patientQuery = Patient.query().select('id').where('id', params.patientId)
    this.applyPatientScope(patientQuery, user)
    const patient = await patientQuery.first()

    if (!patient) {
      return response.notFound({ error: 'Paciente não encontrado.', message: 'Paciente não encontrado.' })
    }

    return await patient
      .related('evaluations')
      .query()
      .select('id', 'patient_id', 'date', 'overall', 'created_at')
      .orderBy('date', 'desc')
      .limit(50)
  }

  /**
   * Store a new evaluation for a patient.
   */
  async store({ auth, params, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    if (user.role === 'secretary') {
      return response.forbidden({
        error: 'Secretárias não têm permissão para registrar avaliações clínicas.',
        message: 'Secretárias não têm permissão para registrar avaliações clínicas.',
      })
    }

    const patientQuery = Patient.query().where('id', params.patientId)
    this.applyPatientScope(patientQuery, user)
    const patient = await patientQuery.first()

    if (!patient) {
      return response.notFound({ error: 'Paciente não encontrado.', message: 'Paciente não encontrado.' })
    }

    const payload = await request.validateUsing(createEvaluationValidator)
    const evalDate = payload.date ? DateTime.fromISO(payload.date) : DateTime.now()

    const evaluation = await patient.related('evaluations').create({
      date: evalDate.isValid ? evalDate : DateTime.now(),
      scores: payload.scores || {},
      overall: payload.overall ?? 0,
    })

    return response.created(evaluation)
  }

  /**
   * Delete an evaluation.
   */
  async destroy({ auth, params, response }: HttpContext) {
    const user = auth.getUserOrFail()

    // Somente o administrador / superadmin pode excluir avaliações
    const isAdmin = ['superadmin', 'clinic_admin', 'admin'].includes(user.role)
    if (!isAdmin) {
      return response.forbidden({
        error: 'Apenas o administrador da clínica pode excluir avaliações.',
        message: 'Apenas o administrador da clínica pode excluir avaliações.',
      })
    }

    const evaluation = await Evaluation.query()
      .where('id', params.id)
      .whereHas('patient', (query) => {
        this.applyPatientScope(query, user)
      })
      .first()

    if (!evaluation) {
      return response.notFound({ error: 'Avaliação não encontrada.', message: 'Avaliação não encontrada.' })
    }

    await evaluation.delete()

    return response.noContent()
  }
}
