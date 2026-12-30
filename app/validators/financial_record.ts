import vine from '@vinejs/vine'

export const createFinancialRecordValidator = vine.compile(
  vine.object({
    patientId: vine.number().positive().nullable().optional(),
    appointmentId: vine.number().positive().nullable().optional(),
    recipientUserId: vine.number().positive().nullable().optional(),
    category: vine.string().trim().maxLength(100).nullable().optional(),
    referenceMonth: vine.string().trim().maxLength(20).nullable().optional(),
    title: vine.string().trim().minLength(1).maxLength(255),
    amount: vine.number().min(0),
    type: vine.enum(['receita', 'despesa'] as const).optional(),
    status: vine.enum(['pendente', 'baixado', 'cancelado'] as const).optional(),
    paymentMethod: vine.string().trim().maxLength(60).nullable().optional(),
    date: vine.string().trim().minLength(8),
  })
)

export const updateFinancialRecordValidator = vine.compile(
  vine.object({
    title: vine.string().trim().minLength(1).maxLength(255).optional(),
    amount: vine.number().min(0).optional(),
    type: vine.enum(['receita', 'despesa'] as const).optional(),
    category: vine.string().trim().maxLength(100).nullable().optional(),
    recipientUserId: vine.number().positive().nullable().optional(),
    referenceMonth: vine.string().trim().maxLength(20).nullable().optional(),
    status: vine.enum(['pendente', 'baixado', 'cancelado'] as const).optional(),
    paymentMethod: vine.string().trim().maxLength(60).nullable().optional(),
    date: vine.string().trim().minLength(8).optional(),
  })
)
