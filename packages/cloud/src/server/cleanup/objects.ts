import type { CloudDatabase } from '#cloud/server/db'
import type { ExpressionBuilder } from 'kysely'

/**
 * No revision refers to the stored file any more, no workspace keeps it as an image, and no
 * collaboration room, design or threads, keeps it as its snapshot, so it can leave the object store.
 */
export function unreferencedObject(expression: ExpressionBuilder<CloudDatabase, 'storageObject'>) {
  return expression.and([
    expression.not(
      expression.exists(
        expression
          .selectFrom('documentRevision')
          .select('documentRevision.id')
          .whereRef('documentRevision.storageObjectId', '=', 'storageObject.id')
      )
    ),
    expression.not(
      expression.exists(
        expression
          .selectFrom('workspaceImage')
          .select('workspaceImage.checksum')
          .whereRef('workspaceImage.storageObjectId', '=', 'storageObject.id')
      )
    ),
    expression.not(
      expression.exists(
        expression
          .selectFrom('documentRoomSnapshot')
          .select('documentRoomSnapshot.documentId')
          .whereRef('documentRoomSnapshot.snapshotObjectId', '=', 'storageObject.id')
      )
    ),
    // A threads room's snapshot, kept as the design room's is (fork, docs/06 §2.0).
    expression.not(
      expression.exists(
        expression
          .selectFrom('threadRoomSnapshot')
          .select('threadRoomSnapshot.documentId')
          .whereRef('threadRoomSnapshot.snapshotObjectId', '=', 'storageObject.id')
      )
    )
  ])
}
