import { delay } from 'es-toolkit'
import { onScopeDispose, shallowRef, type Ref } from 'vue'

import type { CollaborationTicket } from '@open-pencil/cloud/contract'
import { outgrowsLayersRoom, roomHeardOf, showsLatest } from '@open-pencil/collab'

import type { RoomSession } from '@/app/collab/session'
import { onFigWriteStart } from '@/app/document/io/before-write'
import type { EditorStore } from '@/app/editor/session'
import { getLocalCanvasStore, type LocalCanvasMeta } from '@/app/storage/local-store'
import {
  keepStoredVersion,
  storedRevision,
  storedVersion,
  type StoredVersion
} from '@/app/storage/sync'
import { onStorageWorkspaceEvent } from '@/app/storage/workspace/events'
import { getTabForStore, reloadStorageDocumentInTab, shownRevision } from '@/app/tabs'

import type { LeftRoom } from './refusals'
import { uploadStoredDocument } from './upload'

/**
 * Rooms of changes (fork, docs/07 §9.1): the live room of a document too large for a room of all
 * its layers holds only what changed since its stored file. Everyone in it shows that file whole,
 * at a revision no older than the last one the room gave up edits to, and the room's edits on top.
 */

/** How long a tab waits before asking again for a stored revision it could not get. */
const ASK_AGAIN_MS = 5_000

/** The server's revision of the tab's document, or null while the server does not say. */
async function serverRevision(store: EditorStore): Promise<string | null> {
  const binding = store.getStorageBinding()
  if (!binding) return null
  return storedRevision(binding, binding.documentId).catch(() => null)
}

/**
 * Gets a tab ready for its room of changes: its own edits stored, its document exactly the server's
 * latest revision. Returns that revision, or null for a tab that
 * cannot, such as one in a conflict only the person resolves.
 */
async function showStoredRevision(store: EditorStore): Promise<string | null> {
  const documentId = store.getStorageBinding()?.documentId
  if (!documentId) return null
  const status = async () =>
    (await getLocalCanvasStore().getMeta(documentId))?.syncStatus ?? 'synced'
  let latest = await serverRevision(store)
  while (latest === null) {
    await delay(ASK_AGAIN_MS)
    if (!getTabForStore(store)) return null
    latest = await serverRevision(store)
  }
  // What the device's copy says it was edited from does not say what this tab shows.
  while (shownRevision(store) !== latest) {
    if ((await status()) === 'conflict') return null
    if ((await status()) !== 'synced' || store.hasUnsavedChanges()) {
      if (!(await uploadStoredDocument(store))) return null
    }
    const taken = await storedVersion(documentId)
    // What was drawn while it was on its way goes to the server before the document is replaced.
    const unedited = () => !store.hasUnsavedChanges()
    if (!(await reloadStorageDocumentInTab(store, taken, unedited))) continue
    await keepStoredVersion(documentId, taken)
    break
  }
  return shownRevision(store)
}

/** Each tab waiting for its document to be stored, with how to stop waiting. */
const waiting = new WeakMap<EditorStore, () => void>()

/**
 * Has a tab that cannot join its room of changes yet save on its own as it does without a room,
 * and calls `join` once its document is stored.
 */
export function joinOnceStored(store: EditorStore, join: () => Promise<void>): void {
  store.state.autosaveEnabled = true
  waiting.get(store)?.()
  const stop = onStorageWorkspaceEvent((event) => {
    if (!getTabForStore(store)) stop()
    else if (
      event.kind === 'synced' &&
      event.documentId === store.getStorageBinding()?.documentId &&
      !store.hasUnsavedChanges()
    ) {
      stop()
      void join().catch(() => undefined)
    }
  })
  waiting.set(store, stop)
}

/**
 * The document's stored version, asked for again while it cannot be had; null once the tab is no
 * longer `waiting` for it. Meanwhile the tab stays in its room, which keeps taking its edits.
 */
export async function storedVersionOnceReachable(
  documentId: string,
  waiting: () => boolean
): Promise<StoredVersion | null> {
  while (waiting()) {
    const taken = await storedVersion(documentId).catch((error: unknown) => {
      console.warn('[Cloud] The stored document could not be opened again yet:', error)
      return null
    })
    if (taken) return waiting() ? taken : null
    await delay(ASK_AGAIN_MS)
  }
  return null
}

/** Loads every page of the tab's document, as a file's other pages wait to be shown. */
async function loadEveryPage(store: EditorStore): Promise<void> {
  for (const page of store.graph.getPages(true)) await store.loadPageNodes(page.id)
}

/**
 * The ticket to join a room with and, for a room of changes, the stored revision the tab shows by
 * then. Null for a tab that cannot follow such a room yet, which calls `join` once it is stored.
 */
export async function readyToFollow(
  store: EditorStore,
  ticket: CollaborationTicket,
  nextTicket: () => Promise<CollaborationTicket>,
  join: () => Promise<void>
): Promise<{ ticket: CollaborationTicket; revision: string | null } | null> {
  if (ticket.roomFormat !== 'changes') return { ticket, revision: null }
  const revision = await showStoredRevision(store)
  if (revision === null) {
    if (getTabForStore(store)) joinOnceStored(store, join)
    return null
  }
  // Storing the tab's edits can outlast the ticket.
  const fresh = await nextTicket()
  // What was drawn meanwhile is no edit the room would see, so it goes to the server first as well.
  return shownRevision(store) === revision
    ? { ticket: fresh, revision }
    : readyToFollow(store, fresh, nextTicket, join)
}

/**
 * Whether the document has started over in a room the tab fits in, after it was turned away from
 * `left`: one too large for a room of its layers gets one of its changes first.
 */
export async function roomFits(
  store: EditorStore,
  left: LeftRoom,
  next: CollaborationTicket,
  startChanges: (roomId: string) => Promise<void>
): Promise<boolean> {
  if (next.roomId === left.roomId) return false
  if (next.roomFormat === 'changes') return true
  await loadEveryPage(store)
  // One its document filled on its own would be refused again.
  if (left.began || outgrowsLayersRoom(store.graph)) await startChanges(next.roomId)
  return true
}

/** What the room's saver does otherwise in a room of changes. */
export type ChangesSaver = {
  /** Whether the tab follows the room yet; before that it saves nothing. */
  follows: Readonly<Ref<boolean>>
  /**
   * Has the next upload build on the server's revision, if the tab has all of it; whether it may
   * upload. A revision from outside the room, as an older app saves, has everyone open it instead.
   */
  buildOnServer(): Promise<boolean>
  /**
   * Takes out of the room what the upload of this device's copy held; false when that copy is not
   * this tab's latest save, or lacks a layer the room has.
   */
  stored(copy: LocalCanvasMeta): boolean
}

/**
 * Follows a tab's room of changes for the current scope, once the tab may. `onBehind` is told when it
 * shows an older document than the room goes with, and whether it holds edits nobody else has.
 */
export function followChangesRoom(
  store: EditorStore,
  session: RoomSession,
  options: { revision: string; canEdit: boolean; onBehind: (edited: boolean) => void }
): ChangesSaver & { start(): void; stopSaving(): void } {
  const { changes } = session
  if (!changes) throw new Error('The room holds every layer')
  const follows = shallowRef(false)
  let started = false
  let left = false
  const stopped = () => left
  /** What the tab had of the room as the save under way began, the first of any that overlap. */
  let saving: Uint8Array | null = null
  /** The device's copy this tab wrote last, which another window of the document may replace. */
  let written: { copy: number; state: Uint8Array } | null = null
  onScopeDispose(
    onFigWriteStart(store.graph, () => {
      saving ??= changes.state()
    })
  )
  onScopeDispose(
    onStorageWorkspaceEvent((event) => {
      // Another tab of the document writes the same copy, without what only this one has.
      if (event.written?.by !== store.state) return
      const state = saving ?? written?.state
      written = state ? { copy: event.written.revision, state } : null
      saving = null
    })
  )
  onScopeDispose(() => {
    left = true
  })

  /** Whether `revision` is this tab's own latest save, which it may not have told the room of yet. */
  async function storedHere(documentId: string, revision: string): Promise<boolean> {
    const copy = await getLocalCanvasStore().getMeta(documentId)
    return copy?.figRevision === revision && copy.revision === written?.copy
  }

  /** Waits until an editor fills a room that is empty, which a viewer cannot. */
  const filled = () =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (!stopped() && !session.roomHasDocument()) return
        stopWatching()
        resolve()
      }
      const stopWatching = session.saves.onChange(check)
    })

  /** Follows the room once the tab shows the document it goes with. */
  const follow = async () => {
    // The room leaves out what the file has, so the tab needs all of it. What is drawn while the
    // pages come in waits in the session, and goes into the room with the rest.
    await loadEveryPage(store)
    if (!session.roomHasDocument() && !options.canEdit) await filled()
    const { revision } = options
    const heard = session.roomHasDocument() && (await roomHeardOf(changes, revision))
    // Last, and nothing waits after it: the room may give up edits this tab lacks at any moment.
    const latest = await showsLatest(changes, revision, () => serverRevision(store), stopped)
    if (stopped()) return
    if (!latest) {
      options.onBehind(store.hasUnsavedChanges())
      return
    }
    if (session.roomHasDocument()) {
      // A tab that stored edits of its own on the way in has the others open them.
      if (options.canEdit && !heard) changes.openAgain(revision)
      changes.follow()
    } else {
      const unedited = !store.hasUnsavedChanges()
      session.shareDocument(revision)
      if (unedited) session.saves.markSaved(session.saves.counts())
    }
    // A stored file with another root is another document, which this room's edits are not of.
    follows.value = session.hasDocument.value
  }

  return {
    follows,
    start() {
      if (started) return
      started = true
      void follow()
    },
    /** Stops saving for the room, as the tab lacks edits it holds or held until the file is open again. */
    stopSaving() {
      store.state.autosaveEnabled = false
      follows.value = false
    },
    async buildOnServer() {
      const documentId = store.getStorageBinding()?.documentId
      const latest = await serverRevision(store)
      const saves = () => follows.value && !stopped()
      if (!documentId || latest === null || !saves()) return false
      const known =
        latest === options.revision ||
        (await storedHere(documentId, latest)) ||
        (await roomHeardOf(changes, latest))
      if (!saves()) return false
      if (!known) {
        changes.openAgain(latest)
        return false
      }
      await getLocalCanvasStore().updateMeta(documentId, { remoteRevision: latest })
      return true
    },
    stored(copy) {
      const { figRevision, revision } = copy
      if (!follows.value || !figRevision) return false
      if (written?.copy !== revision || changes.missing().size > 0) return false
      if (figRevision !== changes.revision()) changes.stored(written.state, figRevision)
      return true
    }
  }
}
