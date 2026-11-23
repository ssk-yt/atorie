import { describe, expect, test } from 'bun:test'

import { createCloudTestDatabase } from '#cloud-tests/helpers/database'
import { createMemoryObjectStore } from '#cloud-tests/helpers/objects'
import { connectTestClient, until } from '#cloud-tests/helpers/relay'
import {
  COLLAB_ACTIONS,
  decodeRoomUpdate,
  MAX_COLLAB_MESSAGE_BYTES,
  RELAY_SERVER_PEER
} from '#cloud/contract'
import {
  createCollaborationRelay,
  createCollaborationStateStore,
  createCollaborationTicketService,
  createDocumentSharingService
} from '#cloud/server'
import * as Y from 'yjs'

const authSecret = 'collaboration-test-secret-at-least-32-characters'
const relayURL = 'wss://cloud.example.com/api/collaboration/relay'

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
  const tickets = createCollaborationTicketService({
    database: runtime.database,
    sharing: createDocumentSharingService(runtime.database),
    authSecret,
    relayURL
  })
  const store = createCollaborationStateStore(runtime.database, createMemoryObjectStore().store)
  const relay = () =>
    createCollaborationRelay({
      authSecret,
      store,
      maximumMessageBytes: 1_048_576,
      maximumConnectionsPerRoom: 100,
      persistDelayMs: 0
    })
  return { runtime, documentId, tickets, store, relay }
}

describe('collaboration relay with issued tickets', () => {
  test('admits ticket holders and keeps the room in PostgreSQL across relay restarts', async () => {
    const context = await seed()
    try {
      const owner = { userId: 'owner', name: 'Owner', email: 'owner@example.com' }
      const ticket = await context.tickets.issueUserTicket(owner, context.documentId)
      expect(ticket).toMatchObject({
        provider: 'relay',
        serverURL: `${relayURL}?document=${context.documentId}`,
        serverEnforcedWrites: true,
        // Editors ping only a relay its tickets say answers; this one does.
        relayHeartbeat: true
      })

      const first = context.relay()
      const editor = connectTestClient((socket) => first.connect(socket))
      editor.send({ type: 'auth', token: ticket.token })
      await until(() => editor.peerId() !== undefined)
      const document = new Y.Doc()
      document.getText('t').insert(0, 'saved')
      editor.send({
        type: 'message',
        namespace: COLLAB_ACTIONS.yjsUpdate,
        target: null,
        payload: Y.encodeStateAsUpdateV2(document)
      })
      editor.connection.closed()
      await first.close()

      const stored = await context.store.load({ documentId: context.documentId, roomEpoch: 0 })
      // A closing room leaves one snapshot and no log.
      expect(stored.snapshot).not.toBeNull()
      expect(stored.updates).toEqual([])

      const second = context.relay()
      const viewerTicket = await context.tickets.issueUserTicket(
        { userId: 'viewer', name: 'Viewer', email: 'viewer@example.com' },
        context.documentId
      )
      const viewer = connectTestClient((socket) => second.connect(socket))
      viewer.send({ type: 'auth', token: viewerTicket.token })
      await until(() => viewer.peerId() !== undefined)
      viewer.send({
        type: 'message',
        namespace: COLLAB_ACTIONS.syncStep1,
        target: RELAY_SERVER_PEER,
        payload: Y.encodeStateVector(new Y.Doc())
      })
      await until(() => viewer.messages(COLLAB_ACTIONS.syncReply).length > 0)
      const restored = new Y.Doc()
      const reply = decodeRoomUpdate(
        viewer.messages(COLLAB_ACTIONS.syncReply)[0]?.payload ?? new Uint8Array(),
        { limit: MAX_COLLAB_MESSAGE_BYTES, compressed: true }
      )
      if (reply) Y.applyUpdateV2(restored, reply)
      expect(restored.getText('t').toString()).toBe('saved')
      await second.close()
    } finally {
      await context.runtime.close()
    }
  })

  test('issues a threads room ticket to editors, and to viewers once threads are shown to them', async () => {
    const context = await seed()
    try {
      const owner = { userId: 'owner', name: 'Owner', email: 'owner@example.com' }
      const viewer = { userId: 'viewer', name: 'Viewer', email: 'viewer@example.com' }
      const design = await context.tickets.issueUserTicket(owner, context.documentId)
      const threads = await context.tickets.issueThreadsTicket(owner, context.documentId)
      expect(threads).toMatchObject({
        channel: 'threads',
        roomId: `cloud:${context.documentId}:threads:0`,
        permission: 'edit',
        provider: 'relay'
      })
      // Its key is its own: the design room's, which every viewer holds, does not open it.
      expect(threads.roomKey).not.toBe(design.roomKey)
      expect(design.channel).toBeUndefined()

      await expect(context.tickets.issueThreadsTicket(viewer, context.documentId)).rejects.toThrow()
      await context.runtime.database
        .updateTable('document')
        .set({ threadVisibility: 'viewers' })
        .where('id', '=', context.documentId)
        .execute()
      expect(await context.tickets.issueThreadsTicket(viewer, context.documentId)).toMatchObject({
        channel: 'threads',
        permission: 'view'
      })

      // The relay admits the ticket to the threads room, kept apart from the design room.
      const relay = context.relay()
      const writer = connectTestClient((socket) => relay.connect(socket))
      writer.send({ type: 'auth', token: threads.token })
      await until(() => writer.peerId() !== undefined)
      const document = new Y.Doc()
      document.getText('t').insert(0, 'thread')
      writer.send({
        type: 'message',
        namespace: COLLAB_ACTIONS.yjsUpdate,
        target: null,
        payload: Y.encodeStateAsUpdateV2(document)
      })
      writer.connection.closed()
      await relay.close()
      const kept = { documentId: context.documentId, roomEpoch: 0 }
      expect((await context.store.load({ ...kept, channel: 'threads' })).snapshot).not.toBeNull()
      expect((await context.store.load(kept)).snapshot).toBeNull()
    } finally {
      await context.runtime.close()
    }
  })

  test('issues peer-to-peer tickets the relay refuses when no relay is configured', async () => {
    const context = await seed()
    try {
      const tickets = createCollaborationTicketService({
        database: context.runtime.database,
        sharing: createDocumentSharingService(context.runtime.database),
        authSecret
      })
      const ticket = await tickets.issueUserTicket(
        { userId: 'owner', name: 'Owner', email: 'owner@example.com' },
        context.documentId
      )
      expect(ticket).toMatchObject({ provider: 'trystero', serverEnforcedWrites: false })
      const relay = context.relay()
      const client = connectTestClient((socket) => relay.connect(socket))
      client.send({ type: 'auth', token: ticket.token })
      await until(() => client.closed !== null)
      expect(client.closed?.code).toBe(4401)
    } finally {
      await context.runtime.close()
    }
  })
})
