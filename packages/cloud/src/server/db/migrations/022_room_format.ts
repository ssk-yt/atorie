import { sql, type Kysely } from 'kysely'

import { addChecks } from './schema'

/** What a document's live room holds (fork, docs/07 §9.1); `ROOM_FORMATS` in the contract. */
export const ROOM_FORMATS = ['layers', 'changes']

/**
 * Whether a document's live room holds all its layers, or only what changed since its stored file,
 * as one too large for the first does.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await database.schema
    .alterTable('document')
    .addColumn('room_format', 'text', (column) => column.notNull().defaultTo(sql`'layers'`))
    .execute()
  await addChecks(database, [['document', 'room_format', ROOM_FORMATS]])
}

export async function down(database: Kysely<unknown>): Promise<void> {
  await database.schema.alterTable('document').dropColumn('room_format').execute()
}
