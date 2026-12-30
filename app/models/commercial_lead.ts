import { BaseModel, column } from '@adonisjs/lucid/orm'
import { DateTime } from 'luxon'

export type CommercialLeadStatus = 'new' | 'contacted' | 'converted' | 'discarded'

export default class CommercialLead extends BaseModel {
  public static table = 'commercial_leads'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare name: string

  @column()
  declare phone: string

  @column()
  declare email: string | null

  @column()
  declare clinicName: string | null

  @column()
  declare subject: string

  @column()
  declare message: string | null

  @column()
  declare sourcePage: string

  @column()
  declare utmSource: string | null

  @column()
  declare status: CommercialLeadStatus

  @column()
  declare notes: string | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null
}
