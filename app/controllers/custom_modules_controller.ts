import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import CustomModule from '#models/custom_module'
import CustomField from '#models/custom_field'
import {
  createCustomModuleValidator,
  updateCustomModuleValidator,
} from '#validators/custom_module'

export default class CustomModulesController {
  /**
   * List all custom modules with their fields
   */
  async index({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const page = Math.max(Number(request.input('page', 1)) || 1, 1)
    const limit = Math.min(Math.max(Number(request.input('limit', 10)) || 10, 1), 100)
    const category = request.input('category', 'Todas')
    const search = request.input('search', '')
    const withFields = request.input('with_fields', 'false') === 'true'

    const query = CustomModule.query()
      .select('id', 'name', 'description', 'category')
      .where('user_id', user.id)
      .orderBy('name', 'asc')

    if (category && category !== 'Todas') {
      query.where('category', category)
    }

    if (search) {
      query.where((q) => {
        q.whereILike('name', `%${search}%`)
         .orWhereILike('description', `%${search}%`)
      })
    }

    if (withFields) {
      query.preload('fields', (q) => {
        q.select('id', 'module_id', 'label', 'field_type', 'options', 'unit', 'help_text', 'group', 'is_required', 'sort_order')
          .orderBy('sort_order', 'asc')
      })
    } else {
      query.withCount('fields')
    }

    const modules = await query.paginate(page, limit)

    return response.ok(modules)
  }

  /**
   * Get a single custom module by ID with its fields
   */
  async show({ auth, params, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const module = await CustomModule.query()
      .select('id', 'name', 'description', 'category')
      .where('id', params.id)
      .where('user_id', user.id)
      .preload('fields', (query) => {
        query
          .select('id', 'module_id', 'label', 'field_type', 'options', 'unit', 'help_text', 'group', 'is_required', 'sort_order')
          .orderBy('sort_order', 'asc')
      })
      .first()

    if (!module) {
      return response.notFound({ error: 'Módulo não encontrado.' })
    }

    return response.ok(module)
  }

  /**
   * Create a new custom module with fields
   */
  async store({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const { name, description, category, fields } = await request.validateUsing(
      createCustomModuleValidator
    )

    const module = await db.transaction(async (trx) => {
      const created = await CustomModule.create(
        {
          userId: user.id,
          name,
          description: description || null,
          category: category || 'Geral',
        },
        { client: trx }
      )

      if (Array.isArray(fields) && fields.length > 0) {
        const fieldsToCreate = fields.map((f: any, idx: number) => ({
          moduleId: created.id,
          label: f.label,
          fieldType: f.fieldType || 'text',
          options: Array.isArray(f.options) ? JSON.stringify(f.options) : f.options || null,
          unit: f.unit || null,
          helpText: f.helpText || null,
          isRequired: !!f.isRequired,
          group: f.group || null,
          sortOrder: idx,
        }))
        await CustomField.createMany(fieldsToCreate, { client: trx })
      }

      return created
    })

    await module.load('fields')
    return response.created(module)
  }

  /**
   * Update an existing module & its fields
   */
  async update({ auth, params, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const module = await CustomModule.query()
      .where('id', params.id)
      .where('user_id', user.id)
      .first()

    if (!module) {
      return response.notFound({ error: 'Módulo não encontrado.' })
    }

    const { name, description, category, fields } = await request.validateUsing(
      updateCustomModuleValidator
    )

    await db.transaction(async (trx) => {
      module.useTransaction(trx)
      if (name) module.name = name
      if (description !== undefined) module.description = description
      if (category) module.category = category

      await module.save()

      if (Array.isArray(fields)) {
        // Replace existing fields atomically
        await CustomField.query({ client: trx }).where('module_id', module.id).delete()
        if (fields.length > 0) {
          const fieldsToCreate = fields.map((f: any, idx: number) => ({
            moduleId: module.id,
            label: f.label,
            fieldType: f.fieldType || 'text',
            options: Array.isArray(f.options) ? JSON.stringify(f.options) : f.options || null,
            unit: f.unit || null,
            helpText: f.helpText || null,
            isRequired: !!f.isRequired,
            group: f.group || null,
            sortOrder: idx,
          }))
          await CustomField.createMany(fieldsToCreate, { client: trx })
        }
      }
    })

    await module.load('fields')
    return response.ok(module)
  }

  /**
   * Delete a custom module
   */
  async destroy({ auth, params, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const module = await CustomModule.query()
      .where('id', params.id)
      .where('user_id', user.id)
      .first()

    if (!module) {
      return response.notFound({ error: 'Módulo não encontrado.' })
    }

    await module.delete()
    return response.ok({ message: 'Módulo excluído com sucesso.' })
  }
}
