import type { CloudDatabase } from '#cloud/server/db'
import { logCloud, loggedError } from '#cloud/server/logging'
import type { Transaction } from 'kysely'

/** The document's live design room at an epoch, as its tickets name it. */
export function designRoomId(documentId: string, epoch: number): string {
  return `cloud:${documentId}:${epoch}`
}

/**
 * Starts the document's live room over from its stored file: the document moves to a new epoch, so
 * the rooms before it never open again, and what the relay saved of them goes.
 */
export async function startRoomOver(
  transaction: Transaction<CloudDatabase>,
  documentId: string
): Promise<void> {
  await transaction
    .updateTable('document')
    .set({ collaborationEpoch: (expression) => expression('collaborationEpoch', '+', 1) })
    .where('id', '=', documentId)
    .execute()
  await transaction.deleteFrom('documentRoomUpdate').where('documentId', '=', documentId).execute()
  await transaction
    .deleteFrom('documentRoomSnapshot')
    .where('documentId', '=', documentId)
    .execute()
}

/**
 * Tells the relay to end the rooms a document left. What moved the document on stands whatever
 * the hook does; a stale ticket is still turned away by its epoch.
 */
export function endReplacedRooms(
  onRestored: ((documentId: string) => void) | undefined,
  documentId: string
): void {
  try {
    onRestored?.(documentId)
  } catch (error) {
    logCloud('error', 'Ending the replaced rooms of a document failed', {
      error: loggedError(error)
    })
  }
}
