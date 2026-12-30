import vine from '@vinejs/vine'

const customFieldSchema = vine.object({
  label: vine.string().trim().minLength(1).maxLength(255),
  fieldType: vine.string().trim().maxLength(50).optional(),
  options: vine.any().optional(),
  unit: vine.string().trim().maxLength(50).nullable().optional(),
  helpText: vine.string().trim().maxLength(1000).nullable().optional(),
  isRequired: vine.boolean().optional(),
  group: vine.string().trim().maxLength(255).nullable().optional(),
})

export const createCustomModuleValidator = vine.compile(
  vine.object({
    name: vine.string().trim().minLength(1).maxLength(255),
    description: vine.string().trim().maxLength(1000).nullable().optional(),
    category: vine.string().trim().maxLength(120).nullable().optional(),
    fields: vine.array(customFieldSchema).optional(),
  })
)

export const updateCustomModuleValidator = vine.compile(
  vine.object({
    name: vine.string().trim().minLength(1).maxLength(255).optional(),
    description: vine.string().trim().maxLength(1000).nullable().optional(),
    category: vine.string().trim().maxLength(120).nullable().optional(),
    fields: vine.array(customFieldSchema).optional(),
  })
)
