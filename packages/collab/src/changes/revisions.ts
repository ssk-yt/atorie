import * as Y from 'yjs'

import type { YMeta } from '../shared-tree/fields'

/** The state a room had when what its stored file holds was taken out of it. */
const TRIMMED_KEY = 'trimmed'
/** The revision of the stored file the room was last saved as, or began from. */
const REVISION_KEY = 'revision'
/** The revision someone outside the room stored, which everyone in it has to open. */
const OUTSIDE_KEY = 'outside'

/** What a room of changes records of the stored file it goes with. */
export function roomRevisions(meta: YMeta) {
  return {
    /** The stored file's revision everyone here has: a save builds on it, and on no other. */
    revision(): string | undefined {
      const revision = meta.get(REVISION_KEY)
      return typeof revision === 'string' ? revision : undefined
    },
    setRevision: (revision: string) => meta.set(REVISION_KEY, revision),
    /** What the room last gave up, which a peer that is opening the stored file compares. */
    trimmed: (): unknown => meta.get(TRIMMED_KEY),
    setTrimmed: (state: Uint8Array) => meta.set(TRIMMED_KEY, state),
    /** Says someone outside the room stored `revision`, once for everyone to open it. */
    setOutside(revision: string) {
      if (meta.get(OUTSIDE_KEY) !== revision) meta.set(OUTSIDE_KEY, revision)
    },
    /**
     * Whether a transaction says that only the stored file has something this peer does not: the
     * room gave up edits it never received, or someone outside the room stored the file.
     */
    leavesBehind(event: Y.YMapEvent<unknown>, transaction: Y.Transaction): boolean {
      if (event.keysChanged.has(OUTSIDE_KEY)) return true
      if (transaction.local || !event.keysChanged.has(TRIMMED_KEY)) return false
      const state = meta.get(TRIMMED_KEY)
      if (!(state instanceof Uint8Array)) return false
      const had = transaction.beforeState
      return [...Y.decodeStateVector(state)].some(
        ([client, clock]) => (had.get(client) ?? 0) < clock
      )
    }
  }
}
