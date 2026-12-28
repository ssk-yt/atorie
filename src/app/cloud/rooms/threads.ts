import type { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'

import { CloudAPIError } from '@open-pencil/cloud/client'
import {
  COLLAB_ACTIONS,
  RELAY_SERVER_PEER,
  type CollaborationTicket
} from '@open-pencil/cloud/contract'

import { connectCollabRoom } from '@/app/collab/room/connection'
import type { EditorStore } from '@/app/editor/session'
import type {
  ThreadBlobStore,
  ThreadsInboxSource,
  ThreadsRoomLink
} from '@/app/threads/live/access'

import { openCloudDocumentLink } from '../documents/link'
import { isCloudBinding } from '../documents/status'
import { cloudShareLinkTabs } from '../reports/tabs'
import { cloudShareTarget } from '../sharing/document'
import { shareLinkClient, type CloudShareLink } from '../sharing/link'
import { shareLinkInput, viewerLostThreads } from '../sharing/threads'
import { cloudThreadBlobs, sharedCloudThreadBlobs } from './images'
import { cloudRelayTransport } from './relay'
import { onceOnServer } from './upload'

/**
 * How a tab reaches its document's threads room: as someone the document is shared with, through
 * their account, or as whoever followed its link.
 */
type Entry = Pick<ThreadsRoomLink, 'account' | 'name' | 'notify' | 'people'> & {
  first: () => Promise<CollaborationTicket>
  next: () => Promise<CollaborationTicket>
  blobs: (canStore: boolean) => ThreadBlobStore
}

function accountEntry(store: Pick<EditorStore, 'getStorageBinding'>): Entry | null {
  const binding = store.getStorageBinding()
  if (!binding || !isCloudBinding(binding)) return null
  const target = cloudShareTarget(binding)
  if (!target?.discovery.capabilities.collaboration) return null
  const { client } = target
  const { documentId } = binding
  const next = () => client.getThreadsTicket(documentId)
  return {
    // A new document's threads room opens once its first upload has created it on the server.
    first: () => firstThreadsTicket(documentId, next),
    next,
    blobs: (canStore) => cloudThreadBlobs(client, documentId, canStore),
    account: target.accountId,
    name: target.accountName,
    async notify(notices) {
      // Past the day's budget, or for a document that went, the rest are given up quietly.
      await client.postThreadNotices(documentId, notices).catch((error: unknown) => {
        if (!(error instanceof CloudAPIError))
          console.warn('[threads] could not leave notices:', error)
      })
    },
    people: async () =>
      (await client.commentPeople(documentId)).map(({ id, name }) => ({ id, name }))
  }
}

/**
 * The document's first threads ticket. Its room opens once the first upload has created the
 * document on the server; a Cloud with no threads rooms at all, as an upstream server is, knows
 * no such request, and answers so at once, without the `not_found` of a document it lacks.
 */
async function firstThreadsTicket(
  documentId: string,
  next: () => Promise<CollaborationTicket>
): Promise<CollaborationTicket> {
  try {
    return await next()
  } catch (error) {
    const noRooms =
      error instanceof CloudAPIError && error.status === 404 && error.code !== 'not_found'
    if (noRooms) throw error
    return onceOnServer(documentId, next)
  }
}

/** A guest on a link reads the threads as the link shows them, and leaves no notices. */
async function linkEntry(link: CloudShareLink): Promise<Entry | null> {
  const { client, discovery } = await shareLinkClient(link)
  if (!discovery.capabilities.collaboration) return null
  const input = shareLinkInput(link)
  const next = () => client.getSharedThreadsTicket(link.shareId, input)
  return {
    first: next,
    next,
    blobs: () => sharedCloudThreadBlobs(client, link.shareId, input),
    account: null,
    name: null,
    notify: async () => undefined,
    people: async () => []
  }
}

/**
 * Joins the threads of the Cloud document `store` shows to the document's threads room (fork,
 * docs/06 §2.0, 07 §10 7-7): `doc`, the threads' own Yjs document, syncs there with everyone the
 * document shows its threads to, and `awareness` carries this machine's presence among them.
 * Resolves to how to leave and the room's stream of runs as they are written (03 §4.3), or to
 * null when the document is not in Cloud, its server has no relay, or this person may not read
 * its threads. A viewer the room turns away later, as when the threads go to editors only, stops
 * seeing them.
 */
export async function joinCloudThreadsRoom(
  store: EditorStore,
  doc: Y.Doc,
  awareness: Awareness
): Promise<ThreadsRoomLink | null> {
  const link = cloudShareLinkTabs.value.get(store)
  const entry = link ? await linkEntry(link) : accountEntry(store)
  if (!entry) return null
  let first
  try {
    first = await entry.first()
  } catch (error) {
    // Not found: this person may not read the document's threads, which then stay hidden.
    if (error instanceof CloudAPIError && error.status === 404) return null
    throw error
  }
  if (first.provider !== 'relay' || !first.serverURL) return null
  // Kept, since the room may turn the page away before anyone listens.
  let full = false
  let whenFull: (() => void) | null = null
  const connection = connectCollabRoom({
    roomId: first.roomId,
    ydoc: doc,
    awareness,
    updatePeersList: () => undefined,
    joinRoom: cloudRelayTransport(first.serverURL, first, entry.next, {
      onRefused({ tooLarge }) {
        if (!tooLarge) {
          viewerLostThreads(store)
          return
        }
        full = true
        whenFull?.()
      }
    })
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
  const { account, name, notify, people } = entry
  return {
    blobs: entry.blobs(first.permission === 'edit'),
    account,
    name,
    notify,
    people,
    leave: () => void connection.room.leave(),
    stream: connection.room.makeAction(COLLAB_ACTIONS.threadStream),
    onStep(listener) {
      listeners.add(listener)
      listener(inStep)
      return () => listeners.delete(listener)
    },
    onFull(listener) {
      whenFull = listener
      if (full) listener()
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
