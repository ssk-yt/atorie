import { describe, expect, test } from 'bun:test'

import { assignOwnerUser, seedSharing } from '#cloud-tests/helpers/sharing'
import {
  createDocumentSharingService,
  createInvitationOutbox,
  createTransactionalEmailService,
  DocumentShareInvalidError,
  type DocumentInvitationMessage
} from '#cloud/server'

const OWNER_ID = '11111111-1111-4111-8111-111111111111'

describe('document sharing invitations integration', () => {
  test('manages pending invitations', async () => {
    const context = await seedSharing()
    try {
      const created = await context.sharing.createInvitation('owner', context.documentId, {
        email: 'person@example.com',
        permission: 'edit'
      })
      expect(created.token).toMatch(/^[0-9a-f]{48}$/)
      expect(created.invitation).toMatchObject({
        email: 'person@example.com',
        permission: 'edit'
      })
      expect(await context.sharing.listInvitations('owner', context.documentId)).toHaveLength(1)
      const pending = await context.sharing.createInvitation('owner', context.documentId, {
        email: 'pending@example.com',
        permission: 'view'
      })
      await context.sharing.revokeInvitation('owner', context.documentId, pending.invitation.id)
      expect(await context.sharing.listInvitations('owner', context.documentId)).toHaveLength(1)
    } finally {
      await context.runtime.close()
    }
  })

  test('delivers fragment-protected invitation URLs without storing raw tokens', async () => {
    const context = await seedSharing()
    const delivered: DocumentInvitationMessage[] = []
    try {
      await assignOwnerUser(context, {
        id: OWNER_ID,
        name: 'Owner Name',
        email: 'owner@example.com'
      })
      const sharing = createDocumentSharingService(context.runtime.database, {
        publicURL: 'https://cloud.example.com',
        delivery: {
          async sendDocumentInvitation(message) {
            delivered.push(message)
          }
        }
      })
      const created = await sharing.createInvitation(OWNER_ID, context.documentId, {
        email: 'person@example.com',
        permission: 'edit'
      })
      expect(delivered).toHaveLength(1)
      expect(delivered[0]).toMatchObject({
        recipientEmail: 'person@example.com',
        locale: 'en',
        inviterName: 'Owner Name',
        documentName: 'Homepage'
      })
      const deliveryURL = new URL(delivered[0]?.acceptanceURL ?? '')
      expect(
        await sharing.previewInvitation(created.invitation.id, { token: created.token })
      ).toEqual({
        kind: 'document',
        documentName: 'Homepage',
        inviterName: 'Owner Name',
        permission: 'edit',
        expiresAt: created.invitation.expiresAt,
        recipientHint: 'pe****@example.com'
      })
      expect(deliveryURL.origin).toBe('https://cloud.example.com')
      expect(deliveryURL.pathname).toBe(`/invitations/${created.invitation.id}`)
      expect(deliveryURL.search).toBe('')
      expect(deliveryURL.hash).toBe(`#${created.token}`)
      const stored = await context.runtime.database
        .selectFrom('documentInvitation')
        .select('tokenHash')
        .where('id', '=', created.invitation.id)
        .executeTakeFirstOrThrow()
      expect(stored.tokenHash).not.toContain(created.token)
    } finally {
      await context.runtime.close()
    }
  })

  test('stores invitation and encrypted outbox message atomically', async () => {
    const context = await seedSharing()
    try {
      await assignOwnerUser(context, {
        id: OWNER_ID,
        name: 'Owner Name',
        email: 'owner-outbox@example.com'
      })
      const email = createTransactionalEmailService(context.runtime.database, {
        encryptionSecret: 'outbox-test-secret-at-least-32-characters',
        from: 'OpenPencil <cloud@example.com>'
      })
      const sharing = createDocumentSharingService(context.runtime.database, {
        publicURL: 'https://cloud.example.com',
        outbox: createInvitationOutbox(email)
      })
      const created = await sharing.createInvitation(OWNER_ID, context.documentId, {
        email: 'person@example.com',
        permission: 'view'
      })
      expect(
        await context.runtime.database
          .selectFrom('transactionalEmail')
          .select(['idempotencyKey', 'status', 'payloadEncrypted'])
          .executeTakeFirstOrThrow()
      ).toMatchObject({
        idempotencyKey: `document-invitation/${created.invitation.id}`,
        status: 'pending',
        payloadEncrypted: expect.not.stringContaining(created.token)
      })
    } finally {
      await context.runtime.close()
    }
  })

  test('encrypts and consumes OAuth invitation continuations once', async () => {
    const context = await seedSharing()
    try {
      await assignOwnerUser(context, {
        id: OWNER_ID,
        name: 'Owner',
        email: 'owner-continuation@example.com'
      })
      const sharing = createDocumentSharingService(context.runtime.database, {
        continuationSecret: 'continuation-test-secret-at-least-32-characters'
      })
      const created = await sharing.createInvitation(OWNER_ID, context.documentId, {
        email: 'continuation@example.com',
        permission: 'view'
      })
      const continuation = await sharing.createInvitationContinuation({
        invitationId: created.invitation.id,
        token: created.token
      })
      const stored = await context.runtime.database
        .selectFrom('invitationContinuation')
        .select('tokenEncrypted')
        .where('id', '=', continuation.id)
        .executeTakeFirstOrThrow()
      expect(stored.tokenEncrypted).not.toContain(created.token)
      expect(stored.tokenEncrypted.split('.')).toHaveLength(5)
      expect(await sharing.consumeInvitationContinuation(continuation.id)).toEqual({
        invitationId: created.invitation.id,
        token: created.token
      })
      await expect(sharing.consumeInvitationContinuation(continuation.id)).rejects.toBeInstanceOf(
        DocumentShareInvalidError
      )
    } finally {
      await context.runtime.close()
    }
  })

  test('revokes invitations when synchronous compatibility delivery fails', async () => {
    const context = await seedSharing()
    try {
      await assignOwnerUser(context, {
        id: OWNER_ID,
        name: 'Owner',
        email: 'owner-delivery@example.com'
      })
      const sharing = createDocumentSharingService(context.runtime.database, {
        publicURL: 'https://cloud.example.com',
        delivery: {
          async sendDocumentInvitation() {
            throw new Error('SMTP unavailable')
          }
        }
      })
      await expect(
        sharing.createInvitation(OWNER_ID, context.documentId, {
          email: 'failed@example.com',
          permission: 'view'
        })
      ).rejects.toThrow('Invitation delivery failed')
      expect(
        await context.runtime.database
          .selectFrom('documentInvitation')
          .select('revokedAt')
          .where('emailNormalized', '=', 'failed@example.com')
          .executeTakeFirstOrThrow()
      ).toMatchObject({ revokedAt: expect.any(Date) })
    } finally {
      await context.runtime.close()
    }
  })
})

// Fork (docs/07 §9.1): invitations reach the person they name in Home, without the emailed link.
describe('received document invitations', () => {
  const INVITED = { userId: '22222222-2222-4222-8222-222222222222', name: 'Invited' }
  const UNVERIFIED = { userId: '33333333-3333-4333-8333-333333333333', name: 'Unverified' }

  async function seedReceived() {
    const context = await seedSharing()
    await context.runtime.database
      .insertInto('user')
      .values([
        { id: INVITED.userId, name: 'Invited', email: 'Person@Example.com', emailVerified: true },
        {
          id: UNVERIFIED.userId,
          name: 'Unverified',
          email: 'other@example.com',
          emailVerified: false
        }
      ])
      .execute()
    return context
  }

  test('lists, accepts, and declines what names a verified email, without the token', async () => {
    const context = await seedReceived()
    try {
      const invited = { ...INVITED, email: 'Person@Example.com' }
      const editing = await context.sharing.createInvitation('owner', context.documentId, {
        email: 'person@example.com',
        permission: 'edit'
      })
      const viewing = await context.sharing.createInvitation('owner', context.documentId, {
        email: 'person@example.com',
        permission: 'view'
      })
      const listed = await context.sharing.listReceivedInvitations(invited)
      expect(listed.map((invitation) => invitation.id).toSorted()).toEqual(
        [editing.invitation.id, viewing.invitation.id].toSorted()
      )
      expect(listed.find((invitation) => invitation.id === editing.invitation.id)).toMatchObject({
        documentId: context.documentId,
        documentName: 'Homepage',
        kind: 'design',
        permission: 'edit',
        // The seeded owner is no account, so no name.
        inviterName: null
      })

      expect(
        await context.sharing.acceptReceivedInvitation(invited, editing.invitation.id)
      ).toMatchObject({
        kind: 'document',
        grant: { userId: INVITED.userId, permission: 'edit', createdBy: 'owner' }
      })
      await context.sharing.declineReceivedInvitation(invited, viewing.invitation.id)
      expect(await context.sharing.listReceivedInvitations(invited)).toEqual([])
      // Declining closes it for the inviter too; the accepted one stays listed as accepted.
      const remaining = await context.sharing.listInvitations('owner', context.documentId)
      expect(remaining.map((invitation) => invitation.id)).toEqual([editing.invitation.id])
      await expect(
        context.sharing.acceptReceivedInvitation(invited, viewing.invitation.id)
      ).rejects.toBeInstanceOf(DocumentShareInvalidError)
    } finally {
      await context.runtime.close()
    }
  })

  test('shows nothing to another email or an unverified one', async () => {
    const context = await seedReceived()
    try {
      const created = await context.sharing.createInvitation('owner', context.documentId, {
        email: 'other@example.com',
        permission: 'edit'
      })
      const unverified = { ...UNVERIFIED, email: 'other@example.com' }
      const invited = { ...INVITED, email: 'person@example.com' }
      expect(await context.sharing.listReceivedInvitations(unverified)).toEqual([])
      expect(await context.sharing.listReceivedInvitations(invited)).toEqual([])
      for (const actor of [unverified, invited]) {
        await expect(
          context.sharing.acceptReceivedInvitation(actor, created.invitation.id)
        ).rejects.toBeInstanceOf(DocumentShareInvalidError)
        await expect(
          context.sharing.declineReceivedInvitation(actor, created.invitation.id)
        ).rejects.toBeInstanceOf(DocumentShareInvalidError)
      }
      expect(await context.sharing.listInvitations('owner', context.documentId)).toHaveLength(1)
    } finally {
      await context.runtime.close()
    }
  })
})
