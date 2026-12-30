import type { HttpContext } from '@adonisjs/core/http'
import env from '#start/env'
import logger from '@adonisjs/core/services/logger'
import PatientFormRecord from '#models/patient_form_record'
import Patient from '#models/patient'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import crypto from 'node:crypto'
import AuditService from '#services/audit_service'
import NotificationService from '#services/notification_service'
import TenantGuardService from '#services/tenant_guard_service'

export default class PatientFormRecordsController {
  private getSignatureExpiry() {
    const ttlDays = Math.max(1, Number(env.get('PUBLIC_SIGNATURE_TTL_DAYS') || 7))
    return DateTime.now().plus({ days: ttlDays })
  }

  private isSignatureLinkExpired(record: PatientFormRecord): boolean {
    if (record.signatureStatus === 'assinado') return false
    if (!record.signatureTokenExpiresAt) return false
    return DateTime.now() > record.signatureTokenExpiresAt
  }

  private async getPatientScoped(patientId: number | string, user: any) {
    if (user.role === 'secretary') {
      return null
    }
    const query = Patient.query().select('id').where('id', patientId)
    if (user.role === 'superadmin') {
      return await query.first()
    }
    if (user.role === 'clinic_admin' && user.companyId) {
      query.where((q: any) => {
        q.where('company_id', user.companyId).orWhere('user_id', user.id)
      })
    } else {
      // physiotherapist (or admin without companyId) only accesses own assigned patients
      query.where('user_id', user.id)
    }
    return await query.first()
  }

  /**
   * List all filled form records for a specific patient
   */
  async index({ auth, params, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const patient = await this.getPatientScoped(params.patientId, user)
    if (!patient) {
      return response.notFound({ error: 'Paciente não encontrado.' })
    }

    const startDate = request.input('startDate') || request.input('start_date')
    const endDate = request.input('endDate') || request.input('end_date')
    const templateId = request.input('templateId') || request.input('template_id')
    const isFull = request.input('full') === 'true'

    const query = PatientFormRecord.query()
      .where('patient_id', params.patientId)
      .preload('template', (tQuery) => tQuery.select('id', 'title', 'description', 'module_ids'))
      .preload('user', (uQuery) => uQuery.select('id', 'full_name', 'crefito'))
      .orderBy('record_date', 'desc')
      .orderBy('id', 'desc')
      .limit(100)

    if (!isFull) {
      const dialectName = String(db.connection().dialect.name || '').toLowerCase()
      const imagesCountExpr = dialectName.includes('postgres')
        ? `CASE WHEN images IS NOT NULL AND trim(images) LIKE '[%' THEN json_array_length(images::json) ELSE 0 END as images_count`
        : `CASE WHEN images IS NOT NULL AND trim(images) LIKE '[%' THEN json_array_length(images) ELSE 0 END as images_count`

      query
        .select(
          'id',
          'patient_id',
          'template_id',
          'user_id',
          'record_date',
          'signature_status',
          'signature_token',
          'signed_at',
          'signed_by_name',
          'created_at'
        )
        .select(db.raw(`CASE WHEN notes IS NOT NULL AND trim(notes) != '' THEN 1 ELSE 0 END as has_notes`))
        .select(db.raw(imagesCountExpr))
    }

    if (startDate && endDate) {
      query.whereBetween('record_date', [startDate, endDate])
    } else if (startDate) {
      query.where('record_date', '>=', startDate)
    } else if (endDate) {
      query.where('record_date', '<=', endDate)
    }

    if (templateId) {
      query.where('template_id', templateId)
    }

    const records = await query

    if (!isFull) {
      const summaryRecords = records.map((r) => {
        let recModuleIds: number[] = []
        if (r.template?.moduleIds) {
          try {
            recModuleIds = typeof r.template.moduleIds === 'string'
              ? JSON.parse(r.template.moduleIds)
              : r.template.moduleIds
          } catch (e) {}
        }

        const imagesCount = Number(r.$extras?.images_count || 0)
        const hasNotes = Boolean(r.$extras?.has_notes)

        return {
          id: r.id,
          patientId: r.patientId,
          templateId: r.templateId,
          recordDate: r.recordDate,
          signatureStatus: r.signatureStatus || 'pendente',
          signatureToken: r.signatureToken,
          signedAt: r.signedAt,
          signedByName: r.signedByName,
          createdAt: r.createdAt,
          imagesCount,
          hasNotes,
          user: r.user ? { id: r.user.id, fullName: r.user.fullName, crefito: r.user.crefito } : null,
          template: r.template
            ? {
                id: r.template.id,
                title: r.template.title,
                modulesCount: (r.template.title && r.template.title.includes('+'))
                  ? r.template.title.split('+').map((s: string) => s.trim()).filter(Boolean).length
                  : (Array.isArray(recModuleIds) && recModuleIds.length > 0 ? recModuleIds.length : 1),
              }
            : null,
          detailsLoaded: false,
        }
      })

      return response.ok(summaryRecords)
    }

    // Full Mode (when ?full=true is requested, e.g. for complete AI report synthesis)
    const allModuleIds = new Set<number>()
    records.forEach((r) => {
      if (r.template?.moduleIds) {
        try {
          const ids = typeof r.template.moduleIds === 'string' ? JSON.parse(r.template.moduleIds) : r.template.moduleIds
          if (Array.isArray(ids)) {
            ids.forEach((id) => allModuleIds.add(Number(id)))
          }
        } catch (e) {}
      }
    })

    const CustomModule = (await import('#models/custom_module')).default
    const modules = allModuleIds.size > 0
      ? await CustomModule.query()
          .select('id', 'name', 'category', 'description')
          .whereIn('id', Array.from(allModuleIds))
          .preload('fields', (q) =>
            q
              .select('id', 'module_id', 'label', 'field_type', 'options', 'unit', 'help_text', 'group', 'is_required', 'sort_order')
              .orderBy('sort_order', 'asc')
          )
      : []

    const modulesMap = new Map(modules.map((m) => [m.id, m]))

    const formattedRecords = records.map((r) => {
      let recModuleIds: number[] = []
      if (r.template?.moduleIds) {
        try {
          recModuleIds = typeof r.template.moduleIds === 'string' ? JSON.parse(r.template.moduleIds) : r.template.moduleIds
        } catch (e) {}
      }
      const recModules = Array.isArray(recModuleIds) ? recModuleIds.map((id) => modulesMap.get(id)).filter(Boolean) : []

      return {
        ...r.toJSON(),
        detailsLoaded: true,
        template: r.template
          ? {
              ...r.template.toJSON(),
              modules: recModules,
              modulesCount: recModules.length,
            }
          : null,
      }
    })

    return response.ok(formattedRecords)
  }

  /**
   * Get a single completed form record by ID with answers and template
   */
  async show({ auth, params, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const record = await PatientFormRecord.query()
      .where('id', params.id)
      .preload('template', (tQuery) => tQuery.select('id', 'title', 'description', 'module_ids'))
      .preload('user', (uQuery) => uQuery.select('id', 'full_name', 'crefito'))
      .first()

    if (!record) {
      return response.notFound({ error: 'Registro de formulário não encontrado.' })
    }

    const patient = await this.getPatientScoped(record.patientId, user)
    if (!patient) {
      return response.forbidden({ error: 'Acesso não autorizado a este registro.' })
    }

    if (!record.signatureToken || this.isSignatureLinkExpired(record)) {
      record.signatureToken = record.signatureToken || crypto.randomUUID()
      record.signatureStatus = record.signatureStatus || 'pendente'
      record.signatureTokenExpiresAt = this.getSignatureExpiry()
      await record.save()
    }

    let recModules: any[] = []
    if (record.template?.moduleIds) {
      try {
        const moduleIds: number[] = typeof record.template.moduleIds === 'string'
          ? JSON.parse(record.template.moduleIds)
          : record.template.moduleIds
        if (Array.isArray(moduleIds) && moduleIds.length > 0) {
          const CustomModule = (await import('#models/custom_module')).default
          recModules = await CustomModule.query()
            .select('id', 'name', 'category', 'description')
            .whereIn('id', moduleIds)
            .preload('fields', (q) =>
              q
                .select('id', 'module_id', 'label', 'field_type', 'options', 'unit', 'help_text', 'group', 'is_required', 'sort_order')
                .orderBy('sort_order', 'asc')
            )
        }
      } catch (e) {}
    }

    return response.ok({
      ...record.toJSON(),
      detailsLoaded: true,
      template: record.template
        ? {
            ...record.template.toJSON(),
            modules: recModules,
            modulesCount: recModules.length,
          }
        : null,
    })
  }

  /**
   * Store a completed patient form record
   */
  async store({ auth, params, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const patient = await this.getPatientScoped(params.patientId, user)
    if (!patient) {
      return response.notFound({ error: 'Paciente não encontrado.' })
    }

    const { templateId, recordDate, answers, notes, images } = request.only([
      'templateId',
      'recordDate',
      'answers',
      'notes',
      'images',
    ])

    if (!answers) {
      return response.badRequest({ error: 'As respostas do formulário são obrigatórias.' })
    }

    if (templateId && !(await TenantGuardService.canAccessTemplate(templateId, user))) {
      return response.forbidden({
        error: 'Ficha técnica inválida ou pertencente a outra clínica.',
        message: 'Ficha técnica inválida ou pertencente a outra clínica.',
      })
    }

    const rDate = recordDate ? DateTime.fromISO(recordDate) : DateTime.now()
    const signatureToken = crypto.randomUUID()

    const record = await PatientFormRecord.create({
      patientId: Number(params.patientId),
      templateId: templateId || null,
      userId: user.id,
      recordDate: rDate,
      answers: typeof answers === 'object' ? JSON.stringify(answers) : answers,
      notes: notes || null,
      images: images || [],
      signatureStatus: 'pendente',
      signatureToken,
      signatureTokenExpiresAt: this.getSignatureExpiry(),
      signatureImage: null,
      signedAt: null,
      signedByName: null,
      signedByCpf: null,
    })

    await record.load('template', (tQuery) => tQuery.select('id', 'title', 'description', 'module_ids'))
    await record.load('user', (uQuery) => uQuery.select('id', 'full_name', 'crefito'))

    // Sincronizar com agendamento do paciente na data para marcar evolução como preenchida
    try {
      const Appointment = (await import('#models/appointment')).default
      const dateStr = rDate.toISODate()
      if (dateStr) {
        const matchingApp = await Appointment.query()
          .where('patient_id', Number(params.patientId))
          .where('date', dateStr)
          .whereNotIn('status', ['cancelado', 'desmarcado', 'ausente'])
          .first()

        if (matchingApp) {
          matchingApp.notes = notes || record.template?.title || 'Evolução preenchida'
          await matchingApp.save()
        }
      }
    } catch (e) {
      logger.error({ err: e }, 'Erro ao sincronizar evolução com agendamento')
    }

    let recModules: any[] = []
    if (record.template?.moduleIds) {
      try {
        const moduleIds: number[] = typeof record.template.moduleIds === 'string'
          ? JSON.parse(record.template.moduleIds)
          : record.template.moduleIds
        if (Array.isArray(moduleIds) && moduleIds.length > 0) {
          const CustomModule = (await import('#models/custom_module')).default
          recModules = await CustomModule.query()
            .whereIn('id', moduleIds)
            .preload('fields', (q) => q.orderBy('sort_order', 'asc'))
        }
      } catch (e) {}
    }

    return response.created({
      ...record.toJSON(),
      detailsLoaded: true,
      template: record.template
        ? {
            ...record.template.toJSON(),
            modules: recModules,
            modulesCount: recModules.length,
          }
        : null,
    })
  }

  /**
   * Update a completed patient form record
   */
  async update({ auth, params, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const record = await PatientFormRecord.query()
      .where('id', params.id)
      .first()

    if (!record) {
      return response.notFound({ error: 'Registro de formulário não encontrado.' })
    }

    const patient = await this.getPatientScoped(record.patientId, user)
    if (!patient) {
      return response.forbidden({ error: 'Acesso não autorizado a este registro.' })
    }

    if (record.signatureStatus === 'assinado') {
      return response.conflict({
        error: 'Esta avaliação já foi assinada digitalmente pelo paciente e não pode ser alterada.',
        message: 'Esta avaliação já foi assinada digitalmente pelo paciente e não pode ser alterada.',
      })
    }

    const { templateId, recordDate, answers, notes, images } = request.only([
      'templateId',
      'recordDate',
      'answers',
      'notes',
      'images',
    ])

    if (templateId && !(await TenantGuardService.canAccessTemplate(templateId, user))) {
      return response.forbidden({
        error: 'Ficha técnica inválida ou pertencente a outra clínica.',
        message: 'Ficha técnica inválida ou pertencente a outra clínica.',
      })
    }

    if (recordDate) {
      record.recordDate = DateTime.fromISO(recordDate)
    }
    if (templateId !== undefined) {
      record.templateId = templateId || null
    }
    if (answers !== undefined) {
      record.answers = typeof answers === 'object' ? JSON.stringify(answers) : answers
    }
    if (notes !== undefined) {
      record.notes = notes || null
    }
    if (images !== undefined) {
      record.images = images || []
    }

    if (!record.signatureToken) {
      record.signatureToken = crypto.randomUUID()
      record.signatureTokenExpiresAt = this.getSignatureExpiry()
    }

    await record.save()
    await record.load('template', (tQuery) => tQuery.select('id', 'title', 'description', 'module_ids'))
    await record.load('user', (uQuery) => uQuery.select('id', 'full_name', 'crefito'))
    return response.ok(record)
  }

  /**
   * Delete a patient form record
   */
  async destroy({ auth, params, response }: HttpContext) {
    const user = auth.getUserOrFail()

    // Somente o administrador / superadmin pode excluir avaliações
    const isAdmin = ['superadmin', 'clinic_admin', 'admin'].includes(user.role)
    if (!isAdmin) {
      return response.forbidden({ error: 'Apenas o administrador da clínica pode excluir avaliações e laudos.' })
    }

    const record = await PatientFormRecord.query()
      .where('id', params.id)
      .first()

    if (!record) {
      return response.notFound({ error: 'Registro não encontrado.' })
    }

    const patient = await this.getPatientScoped(record.patientId, user)
    if (!patient) {
      return response.forbidden({ error: 'Acesso não autorizado a este registro.' })
    }

    await record.delete()
    return response.ok({ message: 'Registro excluído com sucesso.' })
  }

  /**
   * PUBLIC: Show evaluation summary by public signature token
   */
  async showPublic({ params, response }: HttpContext) {
    const token = params.token
    if (!token) {
      return response.badRequest({ error: 'Token de assinatura inválido.' })
    }

    const record = await PatientFormRecord.query()
      .where('signature_token', token)
      .preload('template', (tQuery) => tQuery.select('id', 'title', 'description', 'module_ids'))
      .preload('patient', (pQuery) => pQuery.select('id', 'name', 'birthdate', 'gender', 'company_id'))
      .preload('user', (uQuery) => uQuery.select('id', 'full_name', 'email', 'crefito', 'avatar_url', 'company_id'))
      .first()

    if (!record) {
      return response.notFound({ error: 'Avaliação não encontrada ou link de assinatura inválido.' })
    }

    if (this.isSignatureLinkExpired(record)) {
      return response.status(410).json({
        error: 'Este link de assinatura expirou. Solicite um novo link à clínica ou ao fisioterapeuta.',
        message: 'Este link de assinatura expirou. Solicite um novo link à clínica ou ao fisioterapeuta.',
        expired: true,
      })
    }

    const isAlreadySigned = record.signatureStatus === 'assinado'

    let recModules: any[] = []
    if (!isAlreadySigned && record.template?.moduleIds) {
      try {
        const moduleIds: number[] = typeof record.template.moduleIds === 'string'
          ? JSON.parse(record.template.moduleIds)
          : record.template.moduleIds
        if (Array.isArray(moduleIds) && moduleIds.length > 0) {
          const CustomModule = (await import('#models/custom_module')).default
          recModules = await CustomModule.query()
            .select('id', 'name', 'category')
            .whereIn('id', moduleIds)
            .preload('fields', (q) =>
              q.select('id', 'module_id', 'label', 'unit', 'sort_order').orderBy('sort_order', 'asc')
            )
        }
      } catch (e) {}
    }

    let parsedAnswers: Record<string, any> = {}
    if (!isAlreadySigned) {
      try {
        parsedAnswers = typeof record.answers === 'string' ? JSON.parse(record.answers) : record.answers
      } catch (e) {
        parsedAnswers = {}
      }
    }

    const companyId = (record as any).companyId || record.patient?.companyId || record.user?.companyId || null
    let clinicData: any = null
    if (companyId) {
      try {
        const Company = (await import('#models/company')).default
        const comp = await Company.query().select('id', 'name', 'logo_url', 'phone').where('id', companyId).first()
        if (comp) {
          clinicData = {
            id: comp.id,
            name: comp.name,
            logoUrl: comp.logoUrl || null,
            phone: comp.phone || null,
          }
        }
      } catch (e) {}
    }

    // LGPD: após assinada, minimiza dados clínicos sensíveis (respostas, fotos e assinatura) na rota pública
    return response.ok({
      id: record.id,
      recordDate: record.recordDate,
      signatureStatus: record.signatureStatus || 'pendente',
      signatureToken: record.signatureToken,
      signatureTokenExpiresAt: record.signatureTokenExpiresAt,
      signatureImage: isAlreadySigned ? null : record.signatureImage,
      signedAt: record.signedAt,
      signedByName: record.signedByName,
      signedByCpf: record.signedByCpf ? '***.***.***-**' : null,
      notes: isAlreadySigned ? null : record.notes,
      images: isAlreadySigned ? [] : (record.images || []),
      patient: record.patient ? {
        id: record.patient.id,
        name: record.patient.name,
        fullName: record.patient.name,
        birthdate: isAlreadySigned ? null : record.patient.birthdate,
        gender: isAlreadySigned ? null : record.patient.gender,
      } : null,
      evaluator: record.user ? {
        id: record.user.id,
        fullName: record.user.fullName,
        email: isAlreadySigned ? null : record.user.email,
        crefito: record.user.crefito,
        avatarUrl: (record.user as any).avatarUrl || null,
      } : null,
      clinic: clinicData,
      template: record.template ? {
        id: record.template.id,
        title: record.template.title,
        description: record.template.description,
        modules: recModules,
      } : null,
      answers: parsedAnswers,
    })
  }

  /**
   * PUBLIC: Submit patient digital signature
   */
  async signPublic({ params, request, response }: HttpContext) {
    const token = params.token
    if (!token) {
      return response.badRequest({ error: 'Token de assinatura inválido.' })
    }

    const record = await PatientFormRecord.query()
      .where('signature_token', token)
      .preload('patient')
      .first()

    if (!record) {
      return response.notFound({ error: 'Avaliação não encontrada ou link de assinatura inválido.' })
    }

    if (record.signatureStatus === 'assinado' && record.signatureImage) {
      return response.conflict({ error: 'Esta avaliação já foi assinada digitalmente e não pode ser alterada.' })
    }

    if (this.isSignatureLinkExpired(record)) {
      return response.status(410).json({
        error: 'Este link de assinatura expirou. Solicite um novo link à clínica ou ao fisioterapeuta.',
        message: 'Este link de assinatura expirou. Solicite um novo link à clínica ou ao fisioterapeuta.',
        expired: true,
      })
    }

    const { signatureImage, signedByName, signedByCpf } = request.only([
      'signatureImage',
      'signedByName',
      'signedByCpf',
    ])

    if (
      !signatureImage ||
      typeof signatureImage !== 'string' ||
      !/^data:image\/(png|jpeg|jpg|webp);base64,/i.test(signatureImage)
    ) {
      return response.badRequest({ error: 'Imagem da assinatura é obrigatória e deve ser PNG, JPEG ou WEBP.' })
    }

    // Proteção contra payload excessivo e consumo de memória (Máximo 500KB)
    if (signatureImage.length > 500 * 1024) {
      return response.badRequest({ error: 'A imagem da assinatura excede o tamanho máximo permitido (500KB).' })
    }

    const safeSignedName =
      typeof signedByName === 'string' && signedByName.trim()
        ? signedByName.trim().slice(0, 160)
        : record.patient?.name || 'Paciente'
    const safeSignedCpf =
      typeof signedByCpf === 'string' && signedByCpf.trim()
        ? signedByCpf.trim().slice(0, 20)
        : record.patient?.cpf || null

    record.signatureImage = signatureImage
    record.signatureStatus = 'assinado'
    record.signedAt = DateTime.now()
    record.signedByName = safeSignedName
    record.signedByCpf = safeSignedCpf

    await record.save()

    await AuditService.log({
      userId: record.userId,
      companyId: record.patient?.companyId || null,
      action: 'SIGN',
      tableName: 'patient_form_records',
      recordId: record.id,
      newData: {
        signedByName: record.signedByName,
        signedByCpf: record.signedByCpf,
        ip: request.ip(),
      },
    })

    await NotificationService.notifyEvaluationSigned({
      companyId: record.patient?.companyId || null,
      evaluatorUserId: record.userId,
      patientName: record.patient?.name || 'Paciente',
      signedByName: record.signedByName,
      recordId: record.id,
    })

    return response.ok({
      success: true,
      message: 'Avaliação assinada com sucesso pelo paciente!',
      signatureStatus: record.signatureStatus,
      signedAt: record.signedAt,
      signedByName: record.signedByName,
    })
  }
}
