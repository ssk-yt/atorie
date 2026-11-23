import { sql, type Kysely } from 'kysely'

import { now, required } from './schema'

/**
 * A document's threads room (fork, docs/06 §2.0): its own Yjs room beside the design room, which
 * a version restore does not start over, and who may read it. Its updates and snapshot sit in
 * tables of their own, so a restore that clears the design room's leaves these alone.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  // Who may read the threads: people who may edit the document, or everyone who may view it,
  // guests with a link included. The room keeps its own epoch.
  await database.schema
    .alterTable('document')
    .addColumn('thread_visibility', 'text', (column) =>
      column
        .notNull()
        .defaultTo('editors')
        .check(sql`thread_visibility in ('editors', 'viewers')`)
    )
    .addColumn('threads_epoch', 'integer', (column) => column.notNull().defaultTo(0))
    .execute()
  await database.schema
    .createTable('thread_room_snapshot')
    .addColumn('document_id', 'uuid', (column) =>
      column.notNull().references('document.id').onDelete('cascade')
    )
    .addColumn('room_epoch', 'integer', required)
    .addColumn('snapshot_object_id', 'uuid', (column) =>
      column.notNull().references('storage_object.id')
    )
    .addColumn('through_sequence', 'integer', required)
    .addColumn('created_at', 'timestamptz', now)
    .addColumn('updated_at', 'timestamptz', now)
    .addPrimaryKeyConstraint('thread_room_snapshot_pkey', ['document_id', 'room_epoch'])
    .execute()
  await database.schema
    .createTable('thread_room_update')
    .addColumn('document_id', 'uuid', (column) =>
      column.notNull().references('document.id').onDelete('cascade')
    )
    .addColumn('room_epoch', 'integer', required)
    .addColumn('sequence', 'integer', required)
    .addColumn('data', 'bytea', required)
    .addColumn('created_at', 'timestamptz', now)
    .addPrimaryKeyConstraint('thread_room_update_pkey', ['document_id', 'room_epoch', 'sequence'])
    .execute()
}

export async function down(database: Kysely<unknown>): Promise<void> {
  await database.schema.dropTable('thread_room_update').execute()
  await database.schema.dropTable('thread_room_snapshot').execute()
  await database.schema
    .alterTable('document')
    .dropColumn('threads_epoch')
    .dropColumn('thread_visibility')
    .execute()
}
