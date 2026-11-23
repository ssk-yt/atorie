import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'

import { CloudAPIError } from '@open-pencil/cloud/client'
import { COLLAB_ACTIONS } from '@open-pencil/cloud/contract'

import { connectCollabRoom } from '@/app/collab/room/connection'
import type { EditorStore } from '@/app/editor/session'
import type { ThreadsRoomLink } from '@/app/threads/live/access'

import { isCloudBinding } from '../documents/status'
import { cloudShareTarget } from '../sharing/document'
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
  return {
    leave: () => void connection.room.leave(),
    stream: connection.room.makeAction(COLLAB_ACTIONS.threadStream)
  }
}
