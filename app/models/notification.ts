import { DateTime } from 'luxon'
import { BaseModel, column, belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import User from '#models/user'
import Company from '#models/company'

export type NotificationCategory = 'clinical' | 'schedule' | 'financial' | 'birthday' | 'system'
export type NotificationSeverity = 'info' | 'success' | 'warning' | 'danger'

export default class Notification extends BaseModel {
  @column({ isPrimary: true })
  declare id: number

  @column()
  declare companyId: number | null

  @column()
  declare userId: number

  @column()
  declare category: NotificationCategory

  @column()
  declare severity: NotificationSeverity

  @column()
  declare title: string

  @column()
  declare message: string

  @column()
  declare link: string | null

  @column({ serializeAs: null })
  declare dedupeKey: string | null

  @column.dateTime()
  declare readAt: DateTime | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @belongsTo(() => User)
  declare user: BelongsTo<typeof User>

  @belongsTo(() => Company)
  declare company: BelongsTo<typeof Company>
}
