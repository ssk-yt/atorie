import type { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'

import { CloudAPIError } from '@open-pencil/cloud/client'
import { COLLAB_ACTIONS, RELAY_SERVER_PEER } from '@open-pencil/cloud/contract'

import { connectCollabRoom } from '@/app/collab/room/connection'
import type { EditorStore } from '@/app/editor/session'
import type {
  ThreadBlobStore,
  ThreadsInboxSource,
  ThreadsRoomLink
} from '@/app/threads/live/access'

import { openCloudDocumentLink } from '../documents/link'
import { isCloudBinding } from '../documents/status'
import { cloudShareTarget } from '../sharing/document'
import { cloudThreadBlobs } from './images'
import { cloudRelayTransport } from './live'
import { onceOnServer } from './upload'

/**
 * Joins the threads of the Cloud document `store` shows to the document's threads room (fork,
 * docs/06 §2.0, 07 §10 7-7): `doc`, the threads' own Yjs document, syncs there with everyone the
 * document shows its threads to, and `awareness` carries this machine's presence among them.
 * Resolves to how to leave and the room's stream of runs as they are written (03 §4.3), or to
 * null when the document is not in Cloud, its server has no relay, or this person may not read
 * its threads.
 */
export async function joinCloudThreadsRoom(
  store: Pick<EditorStore, 'getStorageBinding'>,
  doc: Y.Doc,
  awareness: Awareness
): Promise<ThreadsRoomLink | null> {
  const binding = store.getStorageBinding()
  if (!binding || !isCloudBinding(binding)) return null
  const target = cloudShareTarget(binding)
  if (!target?.discovery.capabilities.collaboration) return null
  const next = () => target.client.getThreadsTicket(binding.documentId)
  let first
  try {
    // A new document's threads room opens once its first upload has created it on the server.
    first = await onceOnServer(binding.documentId, next)
  } catch (error) {
    // Not found: this person may not read the document's threads, which then stay hidden.
    if (error instanceof CloudAPIError && error.status === 404) return null
    throw error
  }
  if (first.provider !== 'relay' || !first.serverURL) return null
  const connection = connectCollabRoom({
    roomId: first.roomId,
    ydoc: doc,
    awareness,
    updatePeersList: () => undefined,
    joinRoom: cloudRelayTransport(first.serverURL, first, next)
  })
  // In step once the room's server has answered this page's state, until the page loses it.
  const listeners = new Set<(inStep: boolean) => void>()
  let inStep = false
  const step = (next: boolean) => {
    if (next === inStep) return
    inStep = next
    for (const listener of listeners) listener(next)
  }
  connection.onSynced((peerId) => {
    if (peerId === RELAY_SERVER_PEER) step(true)
  })
  connection.onPeerLeave((peerId) => {
    if (peerId === RELAY_SERVER_PEER) step(false)
  })
  const blobs: ThreadBlobStore = cloudThreadBlobs(
    target.client,
    binding.documentId,
    first.permission === 'edit'
  )
  const { client } = target
  return {
    blobs,
    account: target.accountId,
    name: target.accountName,
    async notify(notices) {
      // Past the day's budget, or for a document that went, the rest are given up quietly.
      await client.postThreadNotices(binding.documentId, notices).catch((error: unknown) => {
        if (!(error instanceof CloudAPIError))
          console.warn('[threads] could not leave notices:', error)
      })
    },
    people: async () =>
      (await client.commentPeople(binding.documentId)).map(({ id, name }) => ({ id, name })),
    leave: () => void connection.room.leave(),
    stream: connection.room.makeAction(COLLAB_ACTIONS.threadStream),
    onStep(listener) {
      listeners.add(listener)
      listener(inStep)
      return () => listeners.delete(listener)
    },
    resync() {
      // Out of step until the server answers again; a socket that died never does, and the
      // relay transport's heartbeat replaces it, which syncs on its own.
      step(false)
      connection.sendSyncStep1(Y.encodeStateVector(doc), RELAY_SERVER_PEER)
    }
  }
}

/**
 * This person's inbox in the Cloud of the document `store` shows (fork, docs/03 §5.3), or null
 * outside Cloud.
 */
export function cloudThreadsInbox(
  store: Pick<EditorStore, 'getStorageBinding'>
): ThreadsInboxSource | null {
  const binding = store.getStorageBinding()
  if (!binding || !isCloudBinding(binding)) return null
  const target = cloudShareTarget(binding)
  if (!target) return null
  const { client, server } = target
  return {
    documentId: binding.documentId,
    list: () => client.getInbox(),
    read: async (input) => {
      await client.readInbox(input)
    },
    open: (documentId) => openCloudDocumentLink({ documentId, server: server.url, versionId: null })
  }
}
