import vine from '@vinejs/vine'

export const subscribePushValidator = vine.compile(
  vine.object({
    endpoint: vine.string().trim().minLength(15).maxLength(512),
    keys: vine.object({
      p256dh: vine.string().trim().minLength(10).maxLength(255),
      auth: vine.string().trim().minLength(6).maxLength(120),
    }),
    userAgent: vine.string().trim().maxLength(255).optional(),
  })
)

export const unsubscribePushValidator = vine.compile(
  vine.object({
    endpoint: vine.string().trim().minLength(15).maxLength(512),
  })
)
