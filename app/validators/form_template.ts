import vine from '@vinejs/vine'

export const createFormTemplateValidator = vine.compile(
  vine.object({
    title: vine.string().trim().minLength(1).maxLength(255),
    description: vine.string().trim().maxLength(1000).nullable().optional(),
    moduleIds: vine.any().optional(),
  })
)

export const updateFormTemplateValidator = vine.compile(
  vine.object({
    title: vine.string().trim().minLength(1).maxLength(255).optional(),
    description: vine.string().trim().maxLength(1000).nullable().optional(),
    moduleIds: vine.any().optional(),
    isActive: vine.boolean().optional(),
  })
)
