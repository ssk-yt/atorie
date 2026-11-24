import type { Kysely } from 'kysely'

import { addChecks, addIndexes, dropTables, now, required } from './schema'

/** The kinds of thread notice a person's inbox gets (fork, docs/03 §5.3). */
export const THREAD_NOTICE_KINDS = ['mention', 'question', 'complete', 'continued', 'takeover']
/** What an image or file a document's threads hold is (fork, docs/06 §1.3, §1.4). */
export const THREAD_ATTACHMENT_KINDS = ['image', 'file', 'tool-result', 'run-changes']

/**
 * A document's threads' inbox notices and attachments (fork, docs/06 §1.1). A notice tells one
 * person about something in a thread, named by ID only, since the thread lives in the threads
 * room; its excerpt is what the inbox shows for a document that is not open. An attachment row is
 * only the reason to keep an image the workspace holds, which no saved revision uses.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await database.schema
    .createTable('thread_notice')
    // The sender picks it, so a notice sent again lands once.
    .addColumn('id', 'uuid', (column) => column.primaryKey())
    .addColumn('document_id', 'uuid', (column) =>
      column.notNull().references('document.id').onDelete('cascade')
    )
    .addColumn('recipient_id', 'text', required)
    .addColumn('sender_id', 'text', required)
    .addColumn('kind', 'text', required)
    .addColumn('thread_id', 'text', required)
    .addColumn('line_uuid', 'text')
    .addColumn('agent', 'text')
    .addColumn('runner_name', 'text')
    .addColumn('excerpt', 'text', required)
    .addColumn('created_at', 'timestamptz', now)
    .addColumn('read_at', 'timestamptz')
    .execute()
  await database.schema
    .createTable('thread_attachment')
    .addColumn('document_id', 'uuid', (column) =>
      column.notNull().references('document.id').onDelete('cascade')
    )
    .addColumn('workspace_id', 'uuid', required)
    .addColumn('checksum', 'text', required)
    .addColumn('kind', 'text', required)
    .addColumn('media_type', 'text', required)
    .addColumn('name', 'text')
    .addColumn('created_by', 'text', required)
    .addColumn('created_at', 'timestamptz', now)
    .addPrimaryKeyConstraint('thread_attachment_pkey', ['document_id', 'checksum'])
    .execute()
  await addChecks(database, [
    ['thread_notice', 'kind', THREAD_NOTICE_KINDS],
    ['thread_attachment', 'kind', THREAD_ATTACHMENT_KINDS]
  ])
  await addIndexes(database, [
    ['thread_notice', ['recipient_id', 'created_at']],
    ['thread_notice', ['sender_id', 'created_at']],
    ['thread_notice', ['created_at']],
    ['thread_attachment', ['workspace_id', 'checksum']]
  ])
}

export async function down(database: Kysely<unknown>): Promise<void> {
  await dropTables(database, ['thread_notice', 'thread_attachment'])
}
