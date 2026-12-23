import { onScopeDispose } from 'vue'

import type { EditorStore } from '@/app/editor/session'
import { getLocalCanvasStore } from '@/app/storage/local-store'
import { settleStoredConflict } from '@/app/storage/sync'
import { onStorageWorkspaceEvent } from '@/app/storage/workspace/events'

export type RoomConflicts = {
  /**
   * Whether the tab's document is in a conflict that began in this room, whose edits the room
   * therefore holds. One from before may hold edits that never reached the room, so it stays for
   * the person to resolve.
   */
  fromRoom: () => Promise<boolean>
  /**
   * How a tab that does not save gets the room's document stored; a conflict of its own upload,
   * such as one already on its way when another tab took over, ends once that succeeds.
   */
  settleThrough: (store: () => Promise<boolean>) => void
}

/** Follows the conflicts of a tab's document while it is in a room, for the current scope. */
export function followRoomConflicts(store: EditorStore): RoomConflicts {
  const documentId = () => store.getStorageBinding()?.documentId ?? null

  async function conflicted(): Promise<boolean> {
    const id = documentId()
    return !!id && (await getLocalCanvasStore().getMeta(id))?.syncStatus === 'conflict'
  }

  let stored: (() => Promise<boolean>) | null = null
  let settling = false
  let stopped = false
  let carried: Promise<boolean> = conflicted().catch(() => true)

  async function fromRoom(): Promise<boolean> {
    if (!(await conflicted())) {
      carried = Promise.resolve(false)
      return false
    }
    return !(await carried)
  }

  async function settle(): Promise<void> {
    if (settling || !stored) return
    settling = true
    try {
      if (!(await fromRoom()) || !(await stored()) || stopped) return
      const id = documentId()
      if (id && (await conflicted())) await settleStoredConflict(id)
    } finally {
      settling = false
    }
  }

  onScopeDispose(
    onStorageWorkspaceEvent((event) => {
      if (event.documentId === documentId()) void settle().catch(() => undefined)
    })
  )
  onScopeDispose(() => {
    stopped = true
  })

  return {
    fromRoom,
    settleThrough: (store) => {
      stored = store
    }
  }
}
