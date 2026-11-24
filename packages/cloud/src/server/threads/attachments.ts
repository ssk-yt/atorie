import type { CloudDatabase } from '#cloud/server/db'
import { canEditDocument, resolveDocumentAccess } from '#cloud/server/documents/access'
import { DocumentNotFoundError } from '#cloud/server/documents/errors'
import type { Kysely } from 'kysely'

/** An image or file a document's threads hold, as their app reports it. */
export type ThreadAttachmentInput = {
  checksum: string
  kind: 'image' | 'file' | 'tool-result' | 'run-changes'
  mediaType: string
  name?: string
}

/**
 * The images and files a document's threads hold (docs/06 §1.3): uploaded as the workspace's
 * images, then recorded here, so the cleanup that releases images no revision uses keeps them.
 * Deleting the document drops the rows, and the cleanup then frees what nothing else uses.
 */
export function createThreadAttachmentService(database: Kysely<CloudDatabase>) {
  return {
    /** Records what the threads hold, among the images the workspace has; returns how many. */
    async keep(userId: string, documentId: string, attachments: readonly ThreadAttachmentInput[]) {
      const access = await resolveDocumentAccess(database, userId, documentId)
      if (!access || !canEditDocument(access)) throw new DocumentNotFoundError()
      const document = await database
        .selectFrom('document')
        .select('workspaceId')
        .where('id', '=', documentId)
        .executeTakeFirstOrThrow()
      const held = new Set(
        (
          await database
            .selectFrom('workspaceImage')
            .select('checksum')
            .where('workspaceId', '=', document.workspaceId)
            .where(
              'checksum',
              'in',
              attachments.map((attachment) => attachment.checksum)
            )
            .execute()
        ).map((row) => row.checksum)
      )
      const rows = attachments
        .filter((attachment) => held.has(attachment.checksum))
        .map((attachment) => ({
          documentId,
          workspaceId: document.workspaceId,
          checksum: attachment.checksum,
          kind: attachment.kind,
          mediaType: attachment.mediaType,
          name: attachment.name ?? null,
          createdBy: userId
        }))
      if (rows.length > 0)
        await database
          .insertInto('threadAttachment')
          .values(rows)
          .onConflict((conflict) => conflict.columns(['documentId', 'checksum']).doNothing())
          .execute()
      return rows.length
    }
  }
}

export type ThreadAttachmentService = ReturnType<typeof createThreadAttachmentService>
