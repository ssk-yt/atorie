import { createRoomImages } from '#headless/images'
import { joinRelayRoom, RoomTooLargeError } from '#headless/relay'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as Y from 'yjs'

import type { CloudAPIClient } from '@open-pencil/cloud/client'
import type { CollaborationTicket } from '@open-pencil/cloud/contract'
import {
  bindCollabGraphEvents,
  bindDocumentSync,
  bindVariableSync,
  createYjsGraphSync,
  readRoomName,
  readRoot,
  registerYjsObservers,
  roomDocumentData,
  trackRoomSaves,
  TREE_FORMAT,
  writeRoomName,
  type CollabEditor,
  type YNodes,
  type YRecords
} from '@open-pencil/collab'
import type { Editor } from '@open-pencil/core'

const AGENT_COLOR = { r: 0.55, g: 0.36, b: 0.96, a: 1 }
/** A room holding tens of thousands of layers takes the relay most of a minute to send. */
const JOIN_TIMEOUT_MS = 60_000

/**
 * A Yjs client number above any a tab is likely to draw. The room's editor with the lowest
 * number uploads its `.fig` (`electCloudSaver`), which this peer never does: the tabs, those of
 * older apps too, always come before it, so it is only elected where there is no tab to save.
 */
export function agentClientID(): number {
  const [random] = crypto.getRandomValues(new Uint32Array(1))
  return (0xfff00000 | (random & 0xfffff)) >>> 0
}

export type DocumentRoomOptions = {
  editor: Editor
  cloud: CloudAPIClient
  documentId: string
  documentName: string
  ticket: CollaborationTicket
  /** What the others in the room see this peer called. */
  agentName: string
  onEnded: (reason: string) => void
  createSocket?: (url: string) => WebSocket
}

/** Whether this peer may write into the room. */
export const canEdit = (ticket: Pick<CollaborationTicket, 'permission'>) =>
  ticket.permission === 'edit'

/**
 * Puts an editor holding a document's stored file into the document's live room, as a tab's
 * `openRoomSession` with `holdsDocument` does: the room's copy replaces the file's, and from then
 * on each side's edits reach the other. An empty room takes the file's document; one it is too large
 * for rejects with a `RoomTooLargeError`.
 */
export async function joinDocumentRoom(options: DocumentRoomOptions) {
  const { editor, cloud, documentId, ticket } = options
  const editable = canEdit(ticket)
  const ydoc = new Y.Doc()
  // Before anything counts or signs under the number.
  ydoc.clientID = agentClientID()
  const awareness = new awarenessProtocol.Awareness(ydoc)
  const ynodes: YNodes = ydoc.getMap('nodes')
  const yimages = ydoc.getMap<Uint8Array>('images')
  const meta = ydoc.getMap<unknown>('meta')
  const yvariables: YRecords = ydoc.getMap('variables')
  const ycollections: YRecords = ydoc.getMap('collections')
  const data = roomDocumentData(ydoc)
  const saves = trackRoomSaves(ydoc, [
    meta,
    ynodes,
    yimages,
    yvariables,
    ycollections,
    data.entries,
    data.threads,
    data.libraries,
    data.settings
  ])
  const images = createRoomImages({
    ydoc,
    images: () => editor.graph.images,
    cloud,
    documentId,
    canStore: editable
  })
  const peer: CollabEditor = {
    get graph() {
      return editor.graph
    },
    isReadOnly: () => !editable,
    onEditorEvent: editor.onEditorEvent,
    requestRender: () => editor.requestRender(),
    refreshVariables: (scope) => editor.refreshVariables(scope),
    refreshDocumentSettings: () => editor.refreshDocumentSettings()
  }
  let suppressYjsEvents = false
  let suppressGraphSync = false
  let follows = false
  const isFollowing = () => follows

  const documentSync = bindDocumentSync({ editor: peer, ydoc, data, meta, comments: false })
  const sync = createYjsGraphSync({
    fromStoredFile: true,
    getEditor: () => peer,
    getYdoc: () => ydoc,
    getYnodes: () => ynodes,
    getYimages: () => yimages,
    shareImage: (name, bytes) => images.share(name, bytes),
    setSuppressYjsEvents: (value) => {
      suppressYjsEvents = value
    }
  })

  /** Shows the room's document in place of the file's, once the room says it holds this one. */
  function follow() {
    const root = readRoot(meta)
    if (root === undefined || editor.graph.rootId !== root) return
    if (!follows) {
      follows = true
      suppressGraphSync = true
      try {
        sync.syncHeldBackEdits()
        sync.dropLayersOutsideRoom()
      } finally {
        suppressGraphSync = false
      }
    }
    documentSync.follow()
  }

  const stopObservers = registerYjsObservers({
    editor: peer,
    ynodes,
    yimages,
    hasImageRef: (name) => images.hasRef(name),
    getSuppressYjsEvents: () => suppressYjsEvents,
    setSuppressGraphSync: (value) => {
      suppressGraphSync = value
    },
    applyYjsToGraph: (events) => {
      sync.applyYjsToGraph(events)
      follow()
    }
  })
  meta.observe(follow)
  awareness.setLocalState({
    user: { name: options.agentName, color: AGENT_COLOR },
    treeFormat: TREE_FORMAT,
    hasFile: true
  })
  const variableSync = bindVariableSync({ editor: peer, ydoc, yvariables, ycollections })
  const stopGraphEvents = bindCollabGraphEvents({
    editor: peer,
    getYdoc: () => ydoc,
    getYnodes: () => ynodes,
    getSuppressGraphSync: () => suppressGraphSync,
    syncLocalEdit: sync.syncLocalEdit
  })
  const relay = joinRelayRoom({
    ydoc,
    awareness,
    ticket,
    nextTicket: () => cloud.getCollaborationTicket(documentId),
    onEnded: options.onEnded,
    createSocket: options.createSocket
  })

  async function leave() {
    // Unbinding writes an edit still waiting to be sent, so it runs while the room is open.
    stopGraphEvents()
    await images.settled()
    variableSync.dispose()
    documentSync.dispose()
    meta.unobserve(follow)
    stopObservers()
    saves.dispose()
    await relay.leave()
    awareness.destroy()
    ydoc.destroy()
  }

  try {
    await relay.current(JOIN_TIMEOUT_MS)
  } catch (error) {
    await leave()
    throw error
  }
  if (readRoot(meta) === undefined && editable) {
    documentSync.share()
    sync.syncAllNodesToYjs()
    variableSync.share()
    writeRoomName(meta, options.documentName)
    follow()
    // The room now holds the stored file as it is, so nothing in it is unsaved.
    saves.markSaved(saves.counts())
    try {
      await relay.taken(JOIN_TIMEOUT_MS)
    } catch (error) {
      // Still on its way over a slow line, or ended: the next call waits for the room, or reopens.
      if (error instanceof RoomTooLargeError) {
        await leave()
        throw error
      }
    }
  } else if (readRoot(meta) !== undefined && !isFollowing()) {
    await leave()
    throw new Error('The live copy of this document is another one than its stored file')
  }

  return {
    current: relay.current,
    images,
    name: () => readRoomName(meta) ?? options.documentName,
    /** Whether the room holds edits its stored `.fig` lacks, which the next open tab uploads. */
    unsaved: () => saves.unsaved(),
    leave
  }
}

export type DocumentRoom = Awaited<ReturnType<typeof joinDocumentRoom>>
