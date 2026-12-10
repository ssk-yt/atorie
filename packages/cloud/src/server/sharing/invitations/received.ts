import type { AcceptedInvitation, ReceivedInvitation } from '#cloud/contract'
import type { CloudActor } from '#cloud/server/auth'
import type { CloudDatabase } from '#cloud/server/db'
import { uniq } from 'es-toolkit'
import type { Kysely } from 'kysely'
import * as v from 'valibot'

import { dateString } from '../contracts'
import { DocumentShareInvalidError } from '../errors'
import { grantInvitation } from './grant'

const uuidSchema = v.pipe(v.string(), v.uuid())

/**
 * Fork (docs/07 §9.1): invitations reach the person they name in Home, not only through the
 * emailed link. A server that sends no email never hands anyone the token that link carries, so an
 * account whose verified email is the invited one may list, accept, and decline what names it.
 * The verified email is the proof the token would have been; an unverified one sees nothing.
 */
export function createReceivedInvitationService(database: Kysely<CloudDatabase>) {
  async function verifiedEmail(actor: CloudActor): Promise<string | null> {
    const user = await database
      .selectFrom('user')
      .select(['email', 'emailVerified'])
      .where('id', '=', actor.userId)
      .executeTakeFirst()
    return user?.emailVerified ? user.email.trim().toLowerCase() : null
  }

  /** Invitations still open for `email`, on documents that still open. */
  function open(email: string) {
    return database
      .selectFrom('documentInvitation')
      .innerJoin('document', 'document.id', 'documentInvitation.documentId')
      .where('documentInvitation.emailNormalized', '=', email)
      .where('documentInvitation.acceptedAt', 'is', null)
      .where('documentInvitation.revokedAt', 'is', null)
      .where('documentInvitation.expiresAt', '>', new Date())
      .where('document.deletedAt', 'is', null)
      .where('document.disabledAt', 'is', null)
  }

  return {
    async listReceivedInvitations(actor: CloudActor): Promise<ReceivedInvitation[]> {
      const email = await verifiedEmail(actor)
      if (!email) return []
      const rows = await open(email)
        .select([
          'documentInvitation.id',
          'documentInvitation.documentId',
          'documentInvitation.permission',
          'documentInvitation.invitedBy',
          'documentInvitation.invitedAt',
          'documentInvitation.expiresAt',
          'document.name as documentName',
          'document.kind'
        ])
        .orderBy('documentInvitation.invitedAt', 'desc')
        .execute()
      // Invitations can be made by operator tools whose IDs are not accounts.
      const inviters = uniq(rows.map((row) => row.invitedBy)).filter((id) => v.is(uuidSchema, id))
      const names = new Map(
        inviters.length === 0
          ? []
          : (
              await database
                .selectFrom('user')
                .select(['id', 'name'])
                .where('id', 'in', inviters)
                .execute()
            ).map((user) => [user.id, user.name] as const)
      )
      return rows.map((row) => ({
        id: row.id,
        documentId: row.documentId,
        documentName: row.documentName,
        kind: row.kind,
        permission: row.permission,
        inviterName: names.get(row.invitedBy) ?? null,
        invitedAt: dateString(row.invitedAt) ?? '',
        expiresAt: dateString(row.expiresAt) ?? ''
      }))
    },

    async acceptReceivedInvitation(
      actor: CloudActor,
      invitationId: string
    ): Promise<AcceptedInvitation> {
      const email = await verifiedEmail(actor)
      const invitation = email
        ? await open(email)
            .select([
              'documentInvitation.id',
              'documentInvitation.documentId',
              'documentInvitation.permission',
              'documentInvitation.invitedBy'
            ])
            .where('documentInvitation.id', '=', invitationId)
            .executeTakeFirst()
        : undefined
      if (!invitation) throw new DocumentShareInvalidError()
      return grantInvitation(database, actor.userId, invitation)
    },

    /** Closes the invitation as its inviter withdrawing it would, so it leaves their list too. */
    async declineReceivedInvitation(actor: CloudActor, invitationId: string): Promise<void> {
      const email = await verifiedEmail(actor)
      if (!email) throw new DocumentShareInvalidError()
      const result = await database
        .updateTable('documentInvitation')
        .set({ revokedAt: new Date() })
        .where('id', '=', invitationId)
        .where('emailNormalized', '=', email)
        .where('acceptedAt', 'is', null)
        .where('revokedAt', 'is', null)
        .executeTakeFirst()
      if (Number(result.numUpdatedRows) === 0) throw new DocumentShareInvalidError()
    }
  }
}
