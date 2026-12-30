import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'patient_form_records'

  async up() {
    const hasColumn = await this.schema.hasColumn(this.tableName, 'signature_token_expires_at')
    if (!hasColumn) {
      this.schema.alterTable(this.tableName, (table) => {
        table.timestamp('signature_token_expires_at').nullable()
      })
    }
  }

  async down() {
    const hasColumn = await this.schema.hasColumn(this.tableName, 'signature_token_expires_at')
    if (hasColumn) {
      this.schema.alterTable(this.tableName, (table) => {
        table.dropColumn('signature_token_expires_at')
      })
    }
  }
}
