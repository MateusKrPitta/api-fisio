import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'users'

  async up() {
    const hasDismissed = await this.schema.hasColumn(this.tableName, 'onboarding_dismissed')
    const hasCompletedAt = await this.schema.hasColumn(this.tableName, 'onboarding_completed_at')

    if (!hasDismissed || !hasCompletedAt) {
      this.schema.alterTable(this.tableName, (table) => {
        if (!hasDismissed) {
          table.boolean('onboarding_dismissed').notNullable().defaultTo(false)
        }
        if (!hasCompletedAt) {
          table.timestamp('onboarding_completed_at').nullable()
        }
      })
    }
  }

  async down() {
    const hasDismissed = await this.schema.hasColumn(this.tableName, 'onboarding_dismissed')
    const hasCompletedAt = await this.schema.hasColumn(this.tableName, 'onboarding_completed_at')

    if (hasDismissed || hasCompletedAt) {
      this.schema.alterTable(this.tableName, (table) => {
        if (hasDismissed) {
          table.dropColumn('onboarding_dismissed')
        }
        if (hasCompletedAt) {
          table.dropColumn('onboarding_completed_at')
        }
      })
    }
  }
}
