import type * as Y from 'yjs'

import type { CollabEditor } from '../editor'
import { bindCollabGraphEvents } from '../graph-sync'
import { createChangeSync, type ChangeSyncOptions } from './sync'

export type ChangeRoomOptions = Omit<
  ChangeSyncOptions,
  'setSuppressYjsEvents' | 'editor' | 'ydoc'
> & {
  editor: CollabEditor
  ydoc: Y.Doc
  /** Runs what the room brings, for a caller that counts it as no edit of its own. */
  adopt?: (apply: () => void) => void
}

/**
 * Keeps an editor's document in step with a room of changes: its edits go into the room, and the
 * room's into it once the caller says it may `follow`, which takes the whole stored file.
 */
export function bindChangeRoom({ adopt = (apply) => apply(), ...options }: ChangeRoomOptions) {
  const { editor, ydoc } = options
  let suppressYjsEvents = false
  let suppressGraphSync = false
  let disposed = false
  const sync = createChangeSync({
    ...options,
    setSuppressYjsEvents: (value) => {
      suppressYjsEvents = value
    }
  })
  /** Runs what the room brings without sending it back. */
  function take(apply: () => void) {
    if (suppressYjsEvents) return
    suppressGraphSync = true
    try {
      adopt(apply)
    } finally {
      suppressGraphSync = false
    }
  }
  const unobserve = sync.observe(take)
  const unbind = bindCollabGraphEvents({
    editor,
    getYdoc: () => (disposed ? null : ydoc),
    // Only whether the room is open is asked of it: a room of changes has no map of layers.
    getYnodes: () => (disposed ? null : ydoc.getMap('nodes')),
    getSuppressGraphSync: () => suppressGraphSync,
    syncLocalEdit: sync.syncLocalEdit
  })
  return {
    ...sync,
    /** Lays the room's changes over the document; whether it follows the room now. */
    follow(): boolean {
      let follows = false
      take(() => {
        follows = sync.follow()
      })
      return follows
    },
    dispose() {
      // Unbinding writes an edit still waiting to be sent, so it runs while the room is open.
      unbind()
      disposed = true
      unobserve()
      sync.dispose()
    }
  }
}

export type ChangeRoomBinding = ReturnType<typeof bindChangeRoom>
