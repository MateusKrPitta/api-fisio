import type { HttpContext } from '@adonisjs/core/http'
import FormTemplate from '#models/form_template'
import CustomModule from '#models/custom_module'
import PatientFormRecord from '#models/patient_form_record'
import {
  createFormTemplateValidator,
  updateFormTemplateValidator,
} from '#validators/form_template'

export default class FormTemplatesController {
  /**
   * List all form templates ("Fichas Técnicas")
   */
  async index({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const page = Math.max(Number(request.input('page', 1)) || 1, 1)
    const limit = Math.min(Math.max(Number(request.input('limit', 10)) || 10, 1), 100)
    const search = String(request.input('search', '')).trim()

    const query = FormTemplate.query()
      .select('id', 'title', 'description', 'module_ids')
      .where('user_id', user.id)
      .where('is_active', true)

    if (search) {
      query.whereILike('title', `%${search}%`)
    }

    const paginated = await query
      .orderBy('title', 'asc')
      .paginate(page, limit)

    const templates = paginated.all()

    const data = templates.map((t) => {
      let parsedIds: number[] = []
      try {
        parsedIds = t.moduleIds ? (typeof t.moduleIds === 'string' ? JSON.parse(t.moduleIds) : t.moduleIds) : []
      } catch (e) {}

      return {
        ...t.toJSON(),
        moduleIds: parsedIds,
      }
    })

    return response.ok({
      meta: paginated.getMeta(),
      data,
    })
  }

  /**
   * Get a single form template by ID with its hydrated modules and fields
   */
  async show({ auth, params, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const template = await FormTemplate.query()
      .select('id', 'title', 'description', 'module_ids')
      .where('id', params.id)
      .where('user_id', user.id)
      .first()

    if (!template) {
      return response.notFound({ error: 'Ficha Técnica não encontrada.' })
    }

    let moduleIds: number[] = []
    if (template.moduleIds) {
      try {
        const parsed = typeof template.moduleIds === 'string' ? JSON.parse(template.moduleIds) : template.moduleIds
        if (Array.isArray(parsed)) moduleIds = parsed
      } catch {
        moduleIds = []
      }
    }

    const modules = moduleIds.length > 0
      ? await CustomModule.query()
          .select('id', 'name', 'description', 'category')
          .whereIn('id', moduleIds)
          .where('user_id', user.id)
          .preload('fields', (q) =>
            q
              .select('id', 'module_id', 'label', 'field_type', 'options', 'unit', 'help_text', 'group', 'is_required', 'sort_order')
              .orderBy('sort_order', 'asc')
          )
      : []

    return response.ok({
      ...template.toJSON(),
      modules,
    })
  }

  /**
   * Create a new form template
   */
  async store({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const { title, description, moduleIds } = await request.validateUsing(
      createFormTemplateValidator
    )

    const parsedIds: number[] = Array.isArray(moduleIds)
      ? moduleIds.map(Number).filter((n) => !isNaN(n))
      : typeof moduleIds === 'string'
      ? (() => { try { return JSON.parse(moduleIds).map(Number).filter((n: number) => !isNaN(n)) } catch { return [] } })()
      : []

    let safeModuleIds = parsedIds
    if (parsedIds.length > 0 && user.role !== 'superadmin') {
      const owned = await CustomModule.query().whereIn('id', parsedIds).where('user_id', user.id).select('id')
      safeModuleIds = owned.map((m) => m.id)
    }

    const template = await FormTemplate.create({
      userId: user.id,
      title,
      description: description || null,
      moduleIds: JSON.stringify(safeModuleIds),
      isActive: true,
    })

    return response.created(template)
  }

  /**
   * Update a form template
   */
  async update({ auth, params, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const template = await FormTemplate.query()
      .where('id', params.id)
      .where('user_id', user.id)
      .first()

    if (!template) {
      return response.notFound({ error: 'Ficha Técnica não encontrada.' })
    }

    const { title, description, moduleIds, isActive } = await request.validateUsing(
      updateFormTemplateValidator
    )

    if (title) template.title = title
    if (description !== undefined) template.description = description
    if (moduleIds) {
      const parsedIds: number[] = Array.isArray(moduleIds)
        ? moduleIds.map(Number).filter((n) => !isNaN(n))
        : typeof moduleIds === 'string'
        ? (() => { try { return JSON.parse(moduleIds).map(Number).filter((n: number) => !isNaN(n)) } catch { return [] } })()
        : []

      let safeModuleIds = parsedIds
      if (parsedIds.length > 0 && user.role !== 'superadmin') {
        const owned = await CustomModule.query().whereIn('id', parsedIds).where('user_id', user.id).select('id')
        safeModuleIds = owned.map((m) => m.id)
      }
      template.moduleIds = JSON.stringify(safeModuleIds)
    }
    if (isActive !== undefined) template.isActive = isActive

    await template.save()
    return response.ok(template)
  }

  /**
   * Delete a form template
   */
  async destroy({ auth, params, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const template = await FormTemplate.query()
      .where('id', params.id)
      .where('user_id', user.id)
      .first()

    if (!template) {
      return response.notFound({ error: 'Ficha Técnica não encontrada.' })
    }

    const hasRecords = await PatientFormRecord.query()
      .where('template_id', template.id)
      .first()

    if (hasRecords) {
      template.isActive = false
      await template.save()
      return response.ok({ message: 'A avaliação já possuía registros e foi arquivada para preservar o histórico.' })
    }

    try {
      await template.delete()
      return response.ok({ message: 'Ficha Técnica excluída com sucesso.' })
    } catch (err) {
      template.isActive = false
      await template.save()
      return response.ok({ message: 'A avaliação foi arquivada pois já possuía vínculos com pacientes.' })
    }
  }
}
