import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'users'

  async up() {
    const hasColumn = await this.schema.hasColumn(this.tableName, 'last_seen_release_version')
    if (!hasColumn) {
      this.schema.alterTable(this.tableName, (table) => {
        table.string('last_seen_release_version', 40).nullable()
      })
    }
  }

  async down() {
    const hasColumn = await this.schema.hasColumn(this.tableName, 'last_seen_release_version')
    if (hasColumn) {
      this.schema.alterTable(this.tableName, (table) => {
        table.dropColumn('last_seen_release_version')
      })
    }
  }
}
