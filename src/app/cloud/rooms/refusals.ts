import { shallowRef, watch } from 'vue'

import { roomForStore } from '@/app/collab/rooms'
import type { EditorStore } from '@/app/editor/session'
import { getLocalCanvasStore } from '@/app/storage/local-store'
import { onStorageWorkspaceEvent } from '@/app/storage/workspace/events'
import { allTabs, getTabForStore } from '@/app/tabs'

/** Tabs the relay turned away for good, for the status beside the name; they do not rejoin on their own. */
export const cloudRoomsRefused = shallowRef<ReadonlySet<EditorStore>>(new Set())
/** Fork (docs/07 §9.1): refused tabs whose document outgrew its room, which no rejoin changes. */
export const cloudRoomsTooLarge = shallowRef<ReadonlySet<EditorStore>>(new Set())

/** The room a tab was turned away from, which starts over from what the tab saves next. */
export type LeftRoom = {
  roomId: string
  /** The room began with this tab's document, so it would not fit in the next one either. */
  began: boolean
}

/** Each refused tab's watch for its save to start the room over, when it can join again. */
const rejoinWatches = new Map<EditorStore, () => void>()
/** Tabs that joined again on their own once; another refusal stays until the person rejoins. */
const rejoined = new WeakSet<EditorStore>()

/** Each refused tab's watch for its closing, which forgets the refusal with the tab. */
const refusalWatches = new Map<EditorStore, () => void>()

export function setRefused(store: EditorStore, refused: boolean) {
  refusalWatches.get(store)?.()
  refusalWatches.delete(store)
  const next = new Set(cloudRoomsRefused.value)
  if (refused) {
    next.add(store)
    refusalWatches.set(
      store,
      watch(allTabs, () => {
        if (!getTabForStore(store)) setRefused(store, false)
      })
    )
  } else next.delete(store)
  cloudRoomsRefused.value = next
  if (refused) return
  setTooLarge(store, false)
  store.state.leftRoom = null
  rejoinWatches.get(store)?.()
  rejoinWatches.delete(store)
}

export function setTooLarge(store: EditorStore, tooLarge: boolean) {
  if (cloudRoomsTooLarge.value.has(store) === tooLarge) return
  const next = new Set(cloudRoomsTooLarge.value)
  if (tooLarge) next.add(store)
  else next.delete(store)
  cloudRoomsTooLarge.value = next
}

/** Tries `join`; one that fails, or ends without a room, leaves the tab refused as it was. */
export async function leaveRefusal(store: EditorStore, join: () => Promise<void>): Promise<void> {
  const { leftRoom } = store.state
  setRefused(store, false)
  try {
    await join()
  } finally {
    if (!roomForStore(store) && getTabForStore(store)) {
      setRefused(store, true)
      store.state.leftRoom = leftRoom
    }
  }
}

/**
 * Joins again once the server holds the tab's document and its room started over from it, which
 * `startedOver` answers: left out, the tab would save past whoever opens the new room. It waits
 * for a save that holds every edit, as the new room takes its document from the file.
 */
export function rejoinOnceSaved(
  store: EditorStore,
  startedOver: () => Promise<boolean>,
  rejoin: () => Promise<void>
): void {
  if (rejoined.has(store)) return
  let asking = false
  const ready = async (id: string) =>
    !store.hasUnsavedChanges() && (await getLocalCanvasStore().getMeta(id))?.syncStatus === 'synced'

  async function attempt(id: string) {
    if (asking) return
    asking = true
    try {
      if (!(await ready(id)) || !(await startedOver()) || !(await ready(id))) return
      if (!cloudRoomsRefused.value.has(store) || !getTabForStore(store)) return
      rejoined.add(store)
      await leaveRefusal(store, rejoin)
    } finally {
      asking = false
    }
  }

  rejoinWatches.get(store)?.()
  rejoinWatches.set(
    store,
    onStorageWorkspaceEvent((event) => {
      const id = store.getStorageBinding()?.documentId
      if (!id || event.kind !== 'synced' || event.documentId !== id) return
      void attempt(id).catch(() => undefined)
    })
  )
}
