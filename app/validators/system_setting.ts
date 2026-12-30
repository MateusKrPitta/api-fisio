import vine from '@vinejs/vine'

export const updateSystemSettingsValidator = vine.compile(
  vine.object({
    mpAccessToken: vine.string().trim().optional(),
    mpPublicKey: vine.string().trim().optional(),
    mpSandbox: vine.boolean().optional(),
    gracePeriodDays: vine.number().min(0).max(90).optional(),
    defaultTrialDays: vine.number().min(0).max(365).optional(),
    defaultMonthlyPrice: vine.number().min(0).optional(),
  })
)
