import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'commercial_leads'

  async up() {
    const hasTable = await this.schema.hasTable(this.tableName)
    if (!hasTable) {
      this.schema.createTable(this.tableName, (table) => {
        table.increments('id').notNullable()
        table.string('name', 120).notNullable()
        table.string('phone', 30).notNullable()
        table.string('email', 160).nullable()
        table.string('clinic_name', 140).nullable()
        table.string('subject', 80).notNullable().defaultTo('Quero demonstração')
        table.text('message').nullable()
        table.string('source_page', 120).notNullable().defaultTo('/')
        table.string('utm_source', 80).nullable()
        table.string('status', 24).notNullable().defaultTo('new')
        table.text('notes').nullable()
        table.timestamp('created_at').notNullable()
        table.timestamp('updated_at').nullable()

        table.index(['status'], 'commercial_leads_status_idx')
        table.index(['created_at'], 'commercial_leads_created_at_idx')
        table.index(['source_page'], 'commercial_leads_source_page_idx')
      })
    }
  }

  async down() {
    const hasTable = await this.schema.hasTable(this.tableName)
    if (hasTable) {
      this.schema.dropTable(this.tableName)
    }
  }
}
