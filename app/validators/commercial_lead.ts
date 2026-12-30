import vine from '@vinejs/vine'

export const createPublicLeadValidator = vine.create({
  name: vine.string().trim().minLength(2).maxLength(120),
  phone: vine.string().trim().minLength(10).maxLength(30),
  email: vine.string().trim().email().maxLength(160).optional(),
  clinicName: vine.string().trim().maxLength(140).optional(),
  subject: vine.string().trim().minLength(2).maxLength(80).optional(),
  message: vine.string().trim().maxLength(1000).optional(),
  sourcePage: vine.string().trim().maxLength(120).optional(),
  utmSource: vine.string().trim().maxLength(80).optional(),
})

export const updateCommercialLeadValidator = vine.create({
  status: vine.enum(['new', 'contacted', 'converted', 'discarded']).optional(),
  notes: vine.string().trim().maxLength(1000).nullable().optional(),
})
