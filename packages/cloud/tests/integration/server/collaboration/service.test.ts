import { describe, expect, test } from 'bun:test'

import { createCloudTestDatabase } from '#cloud-tests/helpers/database'
import {
  createCollaborationTicketService,
  createDocumentSharingService,
  DocumentNotFoundError
} from '#cloud/server'
import { decodeJwt } from 'jose'

const authSecret = 'collaboration-test-secret-at-least-32-characters'

async function seed() {
  const runtime = await createCloudTestDatabase()
  const workspaceId = crypto.randomUUID()
  const documentId = crypto.randomUUID()
  await runtime.database
    .insertInto('workspace')
    .values({
      id: workspaceId,
      name: 'Design',
      slug: `design-${workspaceId}`,
      createdBy: 'owner',
      ownerId: 'owner'
    })
    .execute()
  await runtime.database
    .insertInto('workspaceMember')
    .values([
      { workspaceId, userId: 'owner', role: 'admin' },
      { workspaceId, userId: 'viewer', role: 'viewer' }
    ])
    .execute()
  await runtime.database
    .insertInto('document')
    .values({ id: documentId, workspaceId, name: 'Homepage', createdBy: 'owner' })
    .execute()
  const sharing = createDocumentSharingService(runtime.database)
  return {
    runtime,
    documentId,
    sharing,
    tickets: createCollaborationTicketService({
      database: runtime.database,
      sharing,
      authSecret
    })
  }
}

const owner = { userId: 'owner', name: 'Owner', email: 'owner@example.com' }

describe('a room of changes', () => {
  test('starts the room over once, and turns away apps and links that cannot follow it', async () => {
    const context = await seed()
    const { documentId, runtime } = context
    const ended: string[] = []
    const tickets = createCollaborationTicketService({
      database: runtime.database,
      sharing: context.sharing,
      authSecret,
      onRoomReplaced: (id) => ended.push(id)
    })
    try {
      const share = await context.sharing.createShare('owner', documentId, { permission: 'edit' })
      const first = await tickets.issueUserTicket(owner, documentId, true)
      expect(first.roomFormat).toBeUndefined()

      await tickets.startChangesRoom(owner, documentId, first.roomId)
      // Another tab the same refusal reached asks as well, and one from the old room later.
      await tickets.startChangesRoom(owner, documentId, first.roomId)
      const next = await tickets.issueUserTicket(owner, documentId, true)
      expect(next).toMatchObject({ roomFormat: 'changes', roomEpoch: first.roomEpoch + 1 })
      await tickets.startChangesRoom(owner, documentId, next.roomId)
      expect((await tickets.issueUserTicket(owner, documentId, true)).roomId).toBe(next.roomId)
      expect(ended).toEqual([documentId])

      await expect(tickets.issueUserTicket(owner, documentId)).rejects.toThrow(
        DocumentNotFoundError
      )
      await expect(
        tickets.issueShareTicket(share.share.id, {
          secret: share.secret,
          guestName: 'Guest',
          guestId: 'guest-1'
        })
      ).rejects.toThrow(DocumentNotFoundError)
      // Its threads live in a room of their own, which this changes nothing about.
      expect((await tickets.issueThreadsTicket(owner, documentId)).roomEpoch).toBe(0)
    } finally {
      await runtime.close()
    }
  })

  test('takes an editor to ask for it', async () => {
    const context = await seed()
    try {
      const viewer = { userId: 'viewer', name: 'Viewer', email: 'viewer@example.com' }
      const { roomId } = await context.tickets.issueUserTicket(viewer, context.documentId)
      await expect(
        context.tickets.startChangesRoom(viewer, context.documentId, roomId)
      ).rejects.toThrow(DocumentNotFoundError)
      expect((await context.tickets.issueUserTicket(owner, context.documentId)).roomId).toBe(roomId)
    } finally {
      await context.runtime.close()
    }
  })
})

describe('collaboration tickets', () => {
  test('issues signed tickets from authenticated document permissions', async () => {
    const context = await seed()
    try {
      const ticket = await context.tickets.issueUserTicket(
        { userId: 'viewer', name: 'Viewer', email: 'viewer@example.com' },
        context.documentId
      )
      expect(ticket).toMatchObject({
        documentId: context.documentId,
        permission: 'view',
        roomEpoch: 0,
        serverEnforcedWrites: false,
        principal: { kind: 'user', userId: 'viewer' }
      })
      expect(ticket.roomId).toBe(`cloud:${context.documentId}:0`)
      expect(ticket.roomKey.length).toBeGreaterThanOrEqual(43)
      expect(decodeJwt(ticket.token)).toMatchObject({
        documentId: context.documentId,
        permission: 'view',
        serverEnforcedWrites: false
      })
    } finally {
      await context.runtime.close()
    }
  })

  test('binds guest tickets to capability permissions and rotated room epochs', async () => {
    const context = await seed()
    try {
      const capability = await context.sharing.createShare('owner', context.documentId, {
        permission: 'edit'
      })
      await context.runtime.database
        .updateTable('document')
        .set({ collaborationEpoch: capability.share.roomEpoch })
        .where('id', '=', context.documentId)
        .execute()
      const rotated = await context.sharing.rotateShare(
        'owner',
        context.documentId,
        capability.share.id
      )
      const ticket = await context.tickets.issueShareTicket(capability.share.id, {
        secret: rotated.secret,
        guestName: 'Guest editor',
        guestId: 'stable-guest-identity'
      })
      expect(ticket).toMatchObject({
        permission: 'edit',
        roomEpoch: 0,
        roomId: `cloud:${context.documentId}:0`,
        principal: {
          kind: 'guest',
          guestId: 'stable-guest-identity',
          name: 'Guest editor'
        },
        serverEnforcedWrites: false
      })
      const ownerTicket = await context.tickets.issueUserTicket(
        { userId: 'owner', name: 'Owner', email: 'owner@example.com' },
        context.documentId
      )
      expect(ownerTicket).toMatchObject({
        roomEpoch: 0,
        roomId: `cloud:${context.documentId}:0`,
        principal: { kind: 'user', userId: 'owner' }
      })
      const secondCapability = await context.sharing.createShare('owner', context.documentId, {
        permission: 'view'
      })
      expect(secondCapability.share.roomEpoch).toBe(0)
      const secondTicket = await context.tickets.issueShareTicket(secondCapability.share.id, {
        secret: secondCapability.secret,
        guestName: 'Guest viewer',
        guestId: 'stable-guest-viewer'
      })
      expect(secondTicket).toMatchObject({ roomEpoch: 0, roomId: `cloud:${context.documentId}:0` })
      await context.sharing.revokeShare('owner', context.documentId, secondCapability.share.id)
      const afterRevocation = await context.tickets.issueUserTicket(
        { userId: 'owner', name: 'Owner', email: 'owner@example.com' },
        context.documentId
      )
      expect(afterRevocation).toMatchObject({
        roomEpoch: 1,
        roomId: `cloud:${context.documentId}:1`
      })
    } finally {
      await context.runtime.close()
    }
  })
})
