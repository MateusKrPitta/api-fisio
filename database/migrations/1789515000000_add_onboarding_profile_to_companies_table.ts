import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'companies'

  async up() {
    const hasReferral = await this.schema.hasColumn(this.tableName, 'referral_source')
    const hasTeamSize = await this.schema.hasColumn(this.tableName, 'team_size')
    const hasPrimaryGoal = await this.schema.hasColumn(this.tableName, 'primary_goal')

    if (!hasReferral || !hasTeamSize || !hasPrimaryGoal) {
      this.schema.alterTable(this.tableName, (table) => {
        if (!hasReferral) table.string('referral_source', 60).nullable()
        if (!hasTeamSize) table.string('team_size', 40).nullable()
        if (!hasPrimaryGoal) table.string('primary_goal', 80).nullable()
      })
    }
  }

  async down() {
    const hasReferral = await this.schema.hasColumn(this.tableName, 'referral_source')
    const hasTeamSize = await this.schema.hasColumn(this.tableName, 'team_size')
    const hasPrimaryGoal = await this.schema.hasColumn(this.tableName, 'primary_goal')

    if (hasReferral || hasTeamSize || hasPrimaryGoal) {
      this.schema.alterTable(this.tableName, (table) => {
        if (hasReferral) table.dropColumn('referral_source')
        if (hasTeamSize) table.dropColumn('team_size')
        if (hasPrimaryGoal) table.dropColumn('primary_goal')
      })
    }
  }
}
