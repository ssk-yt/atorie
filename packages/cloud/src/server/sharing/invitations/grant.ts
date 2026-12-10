import type { AcceptedInvitation, DocumentPermission } from '#cloud/contract'
import type { CloudDatabase } from '#cloud/server/db'
import type { Kysely } from 'kysely'

import { grantContract } from '../contracts'

/**
 * Gives `userId` the access a document invitation offers and marks it accepted, in one
 * transaction. The caller has checked that the invitation is still open and names this person.
 */
export function grantInvitation(
  database: Kysely<CloudDatabase>,
  userId: string,
  invitation: { id: string; documentId: string; permission: DocumentPermission; invitedBy: string }
): Promise<AcceptedInvitation> {
  return database.transaction().execute(async (transaction) => {
    const row = await transaction
      .insertInto('documentGrant')
      .values({
        id: crypto.randomUUID(),
        documentId: invitation.documentId,
        userId,
        permission: invitation.permission,
        // The grant is the inviter's, so "shared by" names them, not the recipient.
        createdBy: invitation.invitedBy,
        revokedAt: null
      })
      .onConflict((conflict) =>
        conflict.columns(['documentId', 'userId']).doUpdateSet({
          permission: invitation.permission,
          createdBy: invitation.invitedBy,
          revokedAt: null,
          updatedAt: new Date()
        })
      )
      .returning([
        'id',
        'documentId',
        'userId',
        'permission',
        'createdBy',
        'createdAt',
        'updatedAt'
      ])
      .executeTakeFirstOrThrow()
    await transaction
      .updateTable('documentInvitation')
      .set({ acceptedAt: new Date() })
      .where('id', '=', invitation.id)
      .where('acceptedAt', 'is', null)
      .execute()
    return { kind: 'document' as const, grant: grantContract(row) }
  })
}
