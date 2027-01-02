import { effectScope, onScopeDispose, shallowRef, watch } from 'vue'

import { RELAY_SERVER_PEER } from '@open-pencil/cloud/contract'
import { outgrowsLayersRoom } from '@open-pencil/collab'
import { cloudMessages } from '@open-pencil/vue/i18n'

import type { RoomImageStore } from '@/app/collab/images'
import { leaveRoom, openDocumentRoom, roomForStore } from '@/app/collab/rooms'
import type { RoomIdentity, RoomSession } from '@/app/collab/session'
import type { JoinCollabRoom } from '@/app/collab/transport'
import type { EditorStore } from '@/app/editor/session'
import { getLocalCanvasStore } from '@/app/storage/local-store'
import { adoptStoredVersion, keepStoredVersion, kickSyncEngine } from '@/app/storage/sync'
import {
  allTabs,
  forgetShownRevision,
  getTabForStore,
  getTabsSnapshot,
  reloadStorageDocumentInTab
} from '@/app/tabs'

import { cloudCommentsChanged } from '../comments/followers'
import { isCloudBinding } from '../documents/status'
import { cloudConnection, cloudConnections, type CloudSessionState } from '../sessions/connection'
import { cloudShareTarget } from '../sharing/document'
import { versionsChanged } from '../versions/history'
import {
  followChangesRoom,
  joinOnceStored,
  readyToFollow,
  roomFits,
  storedVersionOnceReachable
} from './changes'
import { followRoomConflicts } from './conflicts'
import { accountRoomIdentity } from './identity'
import { cloudRoomImages } from './images'
import {
  cloudRoomsRefused,
  leaveRefusal,
  rejoinOnceSaved,
  setRefused,
  setTooLarge,
  type LeftRoom
} from './refusals'
import { cloudRelayTransport } from './relay'
import { electCloudSaver, followSaver } from './saver'
import { onceOnServer, shareRoomUploads, uploadStoredDocument } from './upload'

/** Each Cloud tab's permission in its room, for the status beside the name. */
export const cloudRoomPermissions = shallowRef<ReadonlyMap<EditorStore, 'edit' | 'view'>>(new Map())
/**
 * Tabs that view their room only because the document's owner holds their whole storage
 * allowance, for the status beside the name to say so and how to get editing back.
 */
export const cloudRoomsAtStorageLimit = shallowRef<ReadonlySet<EditorStore>>(new Set())
const starting = new WeakSet<EditorStore>()
/** Tabs taking their document again after a restore, which the new room must not start from. */
const reloading = new WeakSet<EditorStore>()

function setPermission(store: EditorStore, permission: 'edit' | 'view' | null) {
  const next = new Map(cloudRoomPermissions.value)
  if (permission) next.set(store, permission)
  else next.delete(store)
  cloudRoomPermissions.value = next
}

function setAtStorageLimit(store: EditorStore, atLimit: boolean) {
  const next = new Set(cloudRoomsAtStorageLimit.value)
  if (atLimit) next.add(store)
  else next.delete(store)
  cloudRoomsAtStorageLimit.value = next
}

/**
 * Says the room keeps the tab's edits while the relay is in it: the relay logs each edit it
 * forwards, so the tab saves only checkpoints and closes without asking. It is in once it answers
 * the tab's state, which it does on every connection, and out once it leaves. A room of changes
 * takes no edits from a tab before the tab `follows` it.
 */
function followRelay(store: EditorStore, session: RoomSession, follows: () => boolean) {
  const relayed = shallowRef(false)
  const relayOnly = (handler: () => void) => (peerId: string) => {
    if (peerId === RELAY_SERVER_PEER) handler()
  }
  onScopeDispose(
    session.onSynced(
      relayOnly(() => {
        relayed.value = true
      })
    )
  )
  onScopeDispose(
    session.onPeerLeave(
      relayOnly(() => {
        relayed.value = false
      })
    )
  )
  watch(
    () => relayed.value && follows(),
    (keeps) => {
      store.state.roomKeepsEdits = keeps
    },
    { flush: 'sync' }
  )
  onScopeDispose(() => {
    store.state.roomKeepsEdits = false
  })
}

/**
 * Puts a stored document's tab into its room: an empty room takes this tab's document once the
 * relay has answered, one editor saves for everyone, and a viewer never saves.
 */
export function openCloudDocumentRoom(
  store: EditorStore,
  options: {
    roomId: string
    transport: JoinCollabRoom
    permission: 'edit' | 'view'
    /** Why a tab that could edit only views: its owner holds their whole storage allowance. */
    readOnly?: 'storage-limit'
    /** A guest from a link edits but has no account to save with. */
    guest?: boolean
    /**
     * Whether the document is still in this room; false once it was restored to a version, when
     * the room is left for `onRestored` to move the tab on.
     */
    roomIsCurrent?: () => Promise<boolean>
    onRestored?: () => void
    /** How the saver gets the document onto the server; the tab's own upload unless a test stands in. */
    uploadNow?: () => Promise<boolean>
    /** Who the tab is in the room; the device's own identity unless an account names it. */
    identity?: RoomIdentity
    /** Where the room keeps its images: the document's workspace, so the room names them. */
    images?: RoomImageStore
    /**
     * The room holds only what changed since the document's stored file (docs/07 §9.1), which the
     * tab shows whole at `revision`. `onBehind` is told when the tab has to open that file again,
     * and whether it holds edits the room does not.
     */
    changes?: { revision: string; onBehind: (edited: boolean) => void }
    /** Gives an empty room up for one of changes, when the document is too large to fill it. */
    onOutgrown?: () => void
  }
) {
  const canEdit = options.permission === 'edit'
  const canSave = canEdit && !options.guest
  // From here the room changes what the tab shows, which is then no stored revision.
  forgetShownRevision(store)
  let changesSaver: ReturnType<typeof followChangesRoom> | null = null
  const session = openDocumentRoom(
    store,
    options.roomId,
    options.transport,
    options.identity,
    options.images,
    options.changes && {
      onBehind: () => {
        changesSaver?.stopSaving()
        options.changes?.onBehind(false)
      }
    }
  )
  // Everything the room follows lives in one scope, so stopping it leaves nothing behind.
  const scope = effectScope(true)
  const live = scope.run(() => {
    setPermission(store, options.permission)
    setAtStorageLimit(store, options.readOnly === 'storage-limit')
    // A viewer sees the room's edits and makes none, as Figma's view-only files do.
    store.setReadOnly(!canEdit)
    // In a room of changes nobody saves before the tab shows the room's document.
    if (!canSave || options.changes) store.state.autosaveEnabled = false
    onScopeDispose(() => {
      setPermission(store, null)
      setAtStorageLimit(store, false)
      store.setReadOnly(false)
    })
    const changes = options.changes
      ? followChangesRoom(store, session, { ...options.changes, canEdit })
      : null
    changesSaver = changes
    followRelay(store, session, () => changes?.follows.value ?? true)
    // Someone named, renamed, or saved a checkpoint anywhere: an open history loads it again.
    onScopeDispose(session.onVersionsChanged(() => versionsChanged(store)))
    // Someone changed a comment thread: the tab fetches it from the server, which keeps them.
    onScopeDispose(session.onCommentsChanged((threadId) => cloudCommentsChanged(store, threadId)))
    let synced = false
    let shared = false
    let began = false
    onScopeDispose(
      session.onSynced((peerId) => {
        if (peerId === RELAY_SERVER_PEER) synced = true
        else shared = true
      })
    )
    /**
     * The room as the relay turns this tab away from it, when the tab holds all the room did: it
     * took the room's document, and the room is full or nobody else was in it. Otherwise null, as
     * the room may hold or still take edits the tab lacks.
     */
    const leaving = (tooLarge: boolean): LeftRoom | null =>
      synced && (changes?.follows.value ?? true) && (tooLarge || !shared)
        ? { roomId: options.roomId, began }
        : null
    const stopSynced = session.onSynced((peerId) => {
      if (peerId !== RELAY_SERVER_PEER) return
      stopSynced()
      if (changes) {
        changes.start()
        return
      }
      if (!canEdit || session.roomHasDocument()) return
      if (canSave && options.onOutgrown && outgrowsLayersRoom(store.graph)) {
        options.onOutgrown()
        return
      }
      began = true
      session.shareDocument()
      // The tab's document is the stored revision unless it was edited first.
      if (!store.hasUnsavedChanges()) session.saves.markSaved(session.saves.counts())
    })
    onScopeDispose(stopSynced)
    // Unsure whether the document moved on, the saver waits rather than overwrite a restore.
    const roomIsCurrent = async () => {
      const current = options.roomIsCurrent ? await options.roomIsCurrent().catch(() => null) : true
      if (current === false) options.onRestored?.()
      return current === true
    }
    const conflicts = followRoomConflicts(store)
    const saving = followSaver(store, session, canSave, roomIsCurrent, conflicts, changes)
    const saverPeer = () => {
      const elected = electCloudSaver(session.presence(), { clientId: session.clientId, canSave })
      return elected === null || elected === session.clientId
        ? null
        : (session.peerForClient(elected) ?? null)
    }
    const uploads = shareRoomUploads(session.upload, {
      saving,
      saverPeer,
      upload: options.uploadNow ?? (() => uploadStoredDocument(store))
    })
    onScopeDispose(() => uploads.stop())
    /** Whether another tab stores what this one shows, so an upload from here would only conflict. */
    const savedElsewhere = () => canSave && !saving() && saverPeer() !== null
    conflicts.settleThrough(async () => savedElsewhere() && (await uploads.upload()))
    return { upload: uploads.upload, savedElsewhere, leaving }
  })
  if (!live) throw new Error('The room could not start')
  return {
    session,
    /** Whether the server now holds the room's document with every edit this tab has seen. */
    upload: live.upload,
    savedElsewhere: live.savedElsewhere,
    leaving: live.leaving,
    stop: () => scope.stop()
  }
}

type LiveRoom = Pick<ReturnType<typeof openCloudDocumentRoom>, 'stop' | 'upload' | 'savedElsewhere'>

/**
 * Each tab's live Cloud room, stopped when the tab closes or the room starts over, with the
 * watcher that notices the tab closing, which leaving the room stops as well.
 */
const liveRooms = new Map<EditorStore, { room: LiveRoom; stopWatching: () => void }>()
/** The server and account each tab joined its room as, so a change of account joins again. */
const joinedAs = new WeakMap<EditorStore, { serverId: string; accountId: string | null }>()

/**
 * The relay turned the tab away for good, so it leaves the room and nothing waits on it. A viewer
 * stays read-only. An editor that can save takes its saving back: a tab that was not the room's
 * saver had its edits counted as saved by the room, so it uploads the document as it stands, and
 * a newer save from someone else comes back as a conflict to resolve rather than being lost.
 * With `left`, its saves start that room over, whose copy would otherwise undo them on the next
 * opening.
 */
export function leaveRefusedRoom(
  store: EditorStore,
  room: { permission: 'edit' | 'view'; canSave: boolean },
  refusal: { tooLarge: boolean } = { tooLarge: false },
  left: LeftRoom | null = null
): void {
  setRefused(store, true)
  setTooLarge(store, refusal.tooLarge)
  leaveCloudRoom(store)
  if (room.permission === 'view') {
    store.setReadOnly(true)
    return
  }
  if (!room.canSave || !store.getStorageBinding()) return
  store.state.autosaveEnabled = true
  store.state.leftRoom = left?.roomId ?? null
  void store.saveFigFile().catch(() => undefined)
}

/**
 * Joins a refused tab's room again, showing the document as the server holds it. A rejoin that
 * fails, or ends without a room, leaves the tab refused, so it can try again.
 */
export async function rejoinRefusedRoom(store: EditorStore): Promise<void> {
  await leaveRefusal(store, () => restartCloudRoom(store))
}

/** Leaves the room's saving and status behind once its tab closes. */
export function stopWithTab(store: EditorStore, room: LiveRoom): void {
  liveRooms.get(store)?.stopWatching()
  const stopWatching = watch(allTabs, () => {
    if (roomForStore(store)) return
    if (liveRooms.get(store)?.room === room) {
      liveRooms.delete(store)
      room.stop()
    }
    stopWatching()
  })
  liveRooms.set(store, { room, stopWatching })
}

/** Whether a tab joins no room now: it is joining one, changing its document, or was refused. */
function staysOut(store: EditorStore): boolean {
  return starting.has(store) || reloading.has(store) || cloudRoomsRefused.value.has(store)
}

/**
 * Joins a Cloud document's room on its server's relay, when the server runs one. Edits reach
 * everyone in the room as they happen; an empty room takes this tab's document once the relay
 * has answered; a viewer's tab is read-only.
 */
export async function startCloudRoom(store: EditorStore): Promise<void> {
  const binding = store.getStorageBinding()
  if (!binding || !isCloudBinding(binding) || roomForStore(store) || staysOut(store)) return
  const target = cloudShareTarget(binding)
  if (!target?.discovery.capabilities.collaboration) return
  starting.add(store)
  // A tab that closes while its document is on the way stops waiting for it.
  const closed = new AbortController()
  const stopWatching = watch(allTabs, () => {
    if (!getTabForStore(store)) closed.abort()
  })
  try {
    // Edits made outside the room reach the server first, so that it starts over from them.
    const copy = await getLocalCanvasStore()
      .getMeta(binding.documentId)
      .catch(() => null)
    if (copy?.leftRoom) await kickSyncEngine()
    // A new document's room opens once its first upload has created it on the server.
    const nextTicket = () =>
      target.client.getCollaborationTicket(binding.documentId, { followsChanges: true })
    // The document may have moved or been restored, or its tab closed, while an answer came.
    const current = () =>
      store.getStorageBinding()?.documentId === binding.documentId &&
      getTabForStore(store) &&
      !reloading.has(store)
    const offered = await onceOnServer(binding.documentId, nextTicket, closed.signal)
    if (!current()) return
    // Turned away from an earlier room, the tab stays out until it leaves that refusal.
    const join = () =>
      cloudRoomsRefused.value.has(store)
        ? leaveRefusal(store, () => startCloudRoom(store))
        : startCloudRoom(store)
    const followed = await readyToFollow(store, offered, nextTicket, join)
    if (!followed) return
    const { ticket: first, revision } = followed
    if (first.provider !== 'relay' || !first.serverURL || !current()) return
    const { roomId } = first
    const restart = () => void restartCloudRoom(store)
    const startChanges = (from: string) => target.client.startChangesRoom(binding.documentId, from)
    const account = cloudConnection(target.server.id).account
    joinedAs.set(store, { serverId: target.server.id, accountId: account?.id ?? null })
    const room = openCloudDocumentRoom(store, {
      // The account as the connection knows it now, so a new name reaches the room.
      identity: account
        ? accountRoomIdentity(() => cloudConnection(target.server.id).account ?? account)
        : undefined,
      roomId,
      transport: cloudRelayTransport(first.serverURL, first, nextTicket, {
        onRestored: restart,
        onRefused: (refusal) => {
          const left = room.leaving(refusal.tooLarge)
          const access = { permission: first.permission, canSave: true }
          leaveRefusedRoom(store, access, refusal, left)
          if (!left || !refusal.tooLarge) return
          const startedOver = async () => roomFits(store, left, await nextTicket(), startChanges)
          rejoinOnceSaved(store, startedOver, () => startCloudRoom(store))
        }
      }),
      permission: first.permission,
      readOnly: first.readOnly,
      images: cloudRoomImages(target.client, binding.documentId, first.permission === 'edit'),
      roomIsCurrent: async () => (await nextTicket()).roomId === roomId,
      onRestored: restart,
      changes:
        revision === null
          ? undefined
          : { revision, onBehind: (edited) => void openAgain(store, edited) },
      onOutgrown: layersOnly.has(store)
        ? undefined
        : () => void moveToChangesRoom(store, () => startChanges(roomId))
    })
    stopWithTab(store, room)
  } finally {
    stopWatching()
    starting.delete(store)
  }
}

/** Tabs whose server could not give their document a room of changes. */
const layersOnly = new WeakSet<EditorStore>()

/** Takes the tab from an empty room its document is too large for to one of changes. */
async function moveToChangesRoom(store: EditorStore, startChanges: () => Promise<void>) {
  // Out first: the room it is in ends, and its tab would take the stored document over its edits.
  leaveCloudRoom(store)
  starting.add(store)
  try {
    await startChanges()
  } catch (error) {
    console.warn('[Cloud] The document could not get a room of its changes:', error)
    layersOnly.add(store)
  } finally {
    starting.delete(store)
  }
  await startCloudRoom(store).catch(() => undefined)
}

/**
 * Has the tab show its document's stored file again, which holds what its room of changes no longer
 * does. Edits nobody else has go to the server first, where they conflict for the person to settle.
 */
async function openAgain(store: EditorStore, edited: boolean): Promise<void> {
  const documentId = store.getStorageBinding()?.documentId
  const join = () => startCloudRoom(store)
  // Out of the room nothing else keeps a viewer from edits that could not be saved.
  const views = cloudRoomPermissions.value.get(store) === 'view'
  const leave = () => {
    leaveCloudRoom(store)
    if (views) store.setReadOnly(true)
  }
  if (!edited && documentId) {
    const session = roomForStore(store)
    const waiting = () => roomForStore(store) === session && !restarting.has(store)
    const taken = await storedVersionOnceReachable(documentId, waiting)
    if (!taken) return
    restarting.add(store)
    try {
      // The room takes the tab's edits until the moment the file takes the document's place.
      await reloadStorageDocumentInTab(store, taken, () => {
        reloading.add(store)
        leave()
        return true
      })
      await keepStoredVersion(documentId, taken)
      reloading.delete(store)
      await join()
      return
    } catch (error) {
      console.warn('[Cloud] The stored document could not be opened again:', error)
    } finally {
      restarting.delete(store)
      reloading.delete(store)
    }
  }
  leave()
  joinOnceStored(store, join)
  if (edited) await store.saveFigFile().catch(() => undefined)
}

/**
 * Gets the document of `store` onto its server as the tab shows it: through the room's saver
 * while the tab is in a room, or by uploading it itself. Whether it got there.
 */
export function uploadCloudDocument(store: EditorStore): Promise<boolean> {
  return liveRooms.get(store)?.room.upload() ?? uploadStoredDocument(store)
}

/**
 * Save, for a document that may be in a room: the room's saver stores it for everyone, so a tab
 * that is not the saver has it do so, rather than upload over a revision it has not seen.
 */
export async function saveRoomDocument(store: EditorStore): Promise<boolean> {
  const room = liveRooms.get(store)?.room
  if (!room?.savedElsewhere()) return store.saveFigFile()
  if (await room.upload()) return true
  throw new Error(cloudMessages.get().saveFailedDescription)
}

const restarting = new WeakSet<EditorStore>()

/** Takes the tab out of its room, leaving the document it shows as it is. */
export function leaveCloudRoom(store: EditorStore): void {
  const live = liveRooms.get(store)
  live?.stopWatching()
  live?.room.stop()
  liveRooms.delete(store)
  joinedAs.delete(store)
  const session = roomForStore(store)
  if (session) leaveRoom(session)
}

/**
 * Joins the room again as whoever is signed in now, after signing in as another account or out.
 * The relay knows a peer by the account on its ticket, so the old connection cannot carry on.
 */
async function rejoinCloudRoom(store: EditorStore): Promise<void> {
  if (restarting.has(store)) return
  restarting.add(store)
  try {
    leaveCloudRoom(store)
    await startCloudRoom(store)
  } finally {
    restarting.delete(store)
  }
}

/**
 * Sessions that ended for good, unlike a check in progress or a server out of reach for now; one
 * whose terms changed ends until they are accepted, and its rooms with it.
 */
const ENDED: ReadonlySet<CloudSessionState> = new Set([
  'signed-out',
  'expired',
  'closed',
  'two-step',
  'terms'
])

/**
 * Whether the tab's room was joined as someone the server no longer has signed in here: a session
 * that ended, which can keep its account, or another account or none, as signing out leaves. A
 * check in progress or an outage keeps the account, so it changes nothing.
 */
function accountChanged(store: EditorStore): boolean {
  const joined = joinedAs.get(store)
  if (!joined) return false
  const connection = cloudConnection(joined.serverId)
  if (ENDED.has(connection.state)) return true
  return (connection.account?.id ?? null) !== joined.accountId
}

/**
 * Moves a tab to its document's new room after the document was restored to a version: the old
 * room's edits are left behind, the tab shows the restored document, and it joins again.
 */
export async function restartCloudRoom(store: EditorStore): Promise<void> {
  const binding = store.getStorageBinding()
  if (!binding || restarting.has(store)) return
  restarting.add(store)
  reloading.add(store)
  try {
    leaveCloudRoom(store)
    // The tab shows what it downloaded: another tab of the document may still write the local copy.
    await reloadStorageDocumentInTab(store, await adoptStoredVersion(binding.documentId))
    reloading.delete(store)
    // The restore is in the history now; the old room closed before it could say so.
    versionsChanged(store)
    await startCloudRoom(store)
  } finally {
    restarting.delete(store)
    reloading.delete(store)
  }
}

/** Starts the room of every open Cloud document, as tabs open and documents move to Cloud. */
export function watchCloudRooms(): () => void {
  return watch(
    () => {
      // Tabs, their bindings, and sign-ins are reactive; the snapshot carries the stores.
      void allTabs.value
      void cloudConnections.value
      return getTabsSnapshot().map((tab) => [tab.store, tab.store.getStorageBinding()] as const)
    },
    (entries) => {
      for (const [store, binding] of entries) {
        // A tab whose document left Cloud, as Save As makes it a file, leaves the room it joined
        // with its account; a link's guest joins without one, and stays (fork).
        if (!isCloudBinding(binding) && joinedAs.has(store)) {
          leaveCloudRoom(store)
          continue
        }
        const joining = accountChanged(store) ? rejoinCloudRoom(store) : startCloudRoom(store)
        void joining.catch(() => undefined)
      }
    },
    { immediate: true }
  )
}
