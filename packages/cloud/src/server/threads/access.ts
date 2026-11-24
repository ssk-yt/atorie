import type { ThreadAccess, ThreadVisibility } from '#cloud/contract'
import type { CloudDatabase } from '#cloud/server/db'
import { resolveDocumentAccess, type AccessDatabase } from '#cloud/server/documents/access'
import { DocumentNotFoundError } from '#cloud/server/documents/errors'
import type { Kysely } from 'kysely'

/** Someone who may not change who reads a document's threads: only its editors may. */
export class ThreadVisibilityForbiddenError extends Error {
  constructor() {
    super('Only people who may edit the document can change who reads its threads')
    this.name = 'ThreadVisibilityForbiddenError'
  }
}

/** Who may read a live document's threads now, or undefined for a document out of reach. */
export async function threadVisibility(
  database: AccessDatabase,
  documentId: string
): Promise<ThreadVisibility | undefined> {
  const row = await database
    .selectFrom('document')
    .select('threadVisibility')
    .where('id', '=', documentId)
    .where('deletedAt', 'is', null)
    .where('disabledAt', 'is', null)
    .executeTakeFirst()
  return row?.threadVisibility
}

/**
 * Whether `userId` may read the document's threads (docs/06 §2.0): everyone who may edit it, and
 * everyone who may view it once its threads are shown to viewers.
 */
export async function readsThreads(
  database: AccessDatabase,
  userId: string,
  documentId: string
): Promise<boolean> {
  const access = await resolveDocumentAccess(database, userId, documentId)
  if (!access) return false
  if (access.permission === 'edit') return true
  return (await threadVisibility(database, documentId)) === 'viewers'
}

/**
 * Who may read a document's threads, and changing it (docs/03 §5.4). Narrowing it to editors
 * calls `onNarrowed`, for the relay to turn the viewers in the threads room away.
 */
export function createThreadAccessService(
  database: Kysely<CloudDatabase>,
  options: { onNarrowed?: (documentId: string) => void } = {}
) {
  async function access(userId: string, documentId: string): Promise<ThreadAccess> {
    const document = await resolveDocumentAccess(database, userId, documentId)
    const visibility = await threadVisibility(database, documentId)
    if (!document || !visibility) throw new DocumentNotFoundError()
    const canEdit = document.permission === 'edit'
    return { visible: canEdit || visibility === 'viewers', visibility, canChange: canEdit }
  }

  return {
    access,

    async setVisibility(
      userId: string,
      documentId: string,
      visibility: ThreadVisibility
    ): Promise<ThreadAccess> {
      const before = await access(userId, documentId)
      if (!before.canChange) throw new ThreadVisibilityForbiddenError()
      if (before.visibility === visibility) return before
      await database
        .updateTable('document')
        .set({ threadVisibility: visibility })
        .where('id', '=', documentId)
        .execute()
      if (visibility === 'editors') options.onNarrowed?.(documentId)
      return { ...before, visibility }
    }
  }
}

export type ThreadAccessService = ReturnType<typeof createThreadAccessService>
