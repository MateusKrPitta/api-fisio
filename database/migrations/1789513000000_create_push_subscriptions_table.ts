import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'push_subscriptions'

  async up() {
    const hasTable = await this.schema.hasTable(this.tableName)
    if (!hasTable) {
      this.schema.createTable(this.tableName, (table) => {
        table.increments('id').primary()
        table
          .integer('user_id')
          .unsigned()
          .notNullable()
          .references('id')
          .inTable('users')
          .onDelete('CASCADE')
        table
          .integer('company_id')
          .unsigned()
          .nullable()
          .references('id')
          .inTable('companies')
          .onDelete('CASCADE')

        table.string('endpoint', 512).notNullable().unique()
        table.string('p256dh', 255).notNullable()
        table.string('auth', 120).notNullable()
        table.string('user_agent', 255).nullable()
        table.timestamp('last_used_at').nullable()
        table.timestamp('created_at').notNullable()
        table.timestamp('updated_at').nullable()

        table.index(['user_id', 'company_id'], 'idx_push_subscriptions_user_company')
      })
    }
  }

  async down() {
    this.schema.dropTableIfExists(this.tableName)
  }
}
