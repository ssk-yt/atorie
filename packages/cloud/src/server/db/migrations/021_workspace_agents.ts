import type { Kysely } from 'kysely'

import { dropTables, now, required } from './schema'

/**
 * A workspace's agents (fork, docs/06 §1.5): one definition of each agent its documents share,
 * kept as the app hands it, and the agent a new thread starts with. `agents_seeded_at` says the
 * workspace was given its first agents, so two apps that each give them do so once.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await database.schema
    .createTable('workspace_agent')
    .addColumn('workspace_id', 'uuid', (column) =>
      column.notNull().references('workspace.id').onDelete('cascade')
    )
    .addColumn('id', 'text', required)
    .addColumn('name', 'text', required)
    .addColumn('definition', 'jsonb', required)
    .addColumn('updated_by', 'text', required)
    .addColumn('updated_at', 'timestamptz', now)
    .addPrimaryKeyConstraint('workspace_agent_pkey', ['workspace_id', 'id'])
    .addUniqueConstraint('workspace_agent_name_key', ['workspace_id', 'name'])
    .execute()
  await database.schema
    .alterTable('workspace')
    .addColumn('agents_seeded_at', 'timestamptz')
    .addColumn('default_agent', 'text')
    .execute()
}

export async function down(database: Kysely<unknown>): Promise<void> {
  await database.schema
    .alterTable('workspace')
    .dropColumn('agents_seeded_at')
    .dropColumn('default_agent')
    .execute()
  await dropTables(database, ['workspace_agent'])
}
