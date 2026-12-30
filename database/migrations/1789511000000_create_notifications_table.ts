import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'notifications'

  async up() {
    const hasTable = await this.schema.hasTable(this.tableName)
    if (!hasTable) {
      this.schema.createTable(this.tableName, (table) => {
        table.increments('id').primary()
        table
          .integer('company_id')
          .unsigned()
          .nullable()
          .references('id')
          .inTable('companies')
          .onDelete('CASCADE')
        table
          .integer('user_id')
          .unsigned()
          .notNullable()
          .references('id')
          .inTable('users')
          .onDelete('CASCADE')

        table.string('category', 30).notNullable().defaultTo('system')
        table.string('severity', 20).notNullable().defaultTo('info')
        table.string('title', 160).notNullable()
        table.string('message', 360).notNullable()
        table.string('link', 255).nullable()
        table.string('dedupe_key', 120).nullable()
        table.timestamp('read_at').nullable()
        table.timestamp('created_at').notNullable()

        table.index(['user_id', 'read_at', 'created_at'], 'idx_notifications_user_read_created')
        table.index(['company_id'], 'idx_notifications_company')
        table.index(['user_id', 'dedupe_key'], 'idx_notifications_user_dedupe')
      })
    }
  }

  async down() {
    this.schema.dropTableIfExists(this.tableName)
  }
}
