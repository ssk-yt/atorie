import * as Y from 'yjs'

import { openRoomDocument, type RoomDocument } from './document'
import type { CollaborationRoomIdentity, CollaborationStateStore } from './persistence'

/**
 * When a room folds its log into a fresh snapshot: after this many updates or bytes logged, or,
 * fork (docs/07 §9.1), at once when it opens with at least `openBytes` logged.
 */
export type RoomLogLimits = { updates: number; bytes: number; openBytes?: number }

export type RoomLog = {
  /**
   * Saves what the document took since the last save: one merged update in the log, or a snapshot
   * in the log's place once it reaches its limits, as the room closes, or after a failed save.
   * Saves run one at a time; a refused one rejects, and the next save writes a snapshot.
   */
  save(options?: { closing?: boolean }): Promise<void>
}

/**
 * A room's document as its store saved it, its snapshot with the updates logged after it, and the
 * log its saves go to. Each room has one writer, the relay holding it, so sequences only grow.
 */
export async function openRoomLog(
  store: CollaborationStateStore,
  room: CollaborationRoomIdentity,
  limits: RoomLogLimits
): Promise<{ document: RoomDocument; log: RoomLog; folds: boolean }> {
  const saved = await store.load(room)
  const document = openRoomDocument(saved.snapshot, saved.updates)

  /** Updates since the last save, which the next one logs. */
  let pending: Uint8Array[] = []
  document.onUpdate((update) => pending.push(update))
  /** The last sequence a save may have written: an append that failed may still have landed. */
  let sequence = saved.sequence
  let loggedCount = saved.updates.length
  let loggedBytes = saved.updates.reduce((total, update) => total + update.byteLength, 0)
  /**
   * Set by a failed save, after which only a snapshot is sure to hold the room; and, fork (docs/07
   * §9.1), by a log the room opened with that is worth folding. A Cloudflare room loads again each
   * time its object wakes, reading the whole log from the database each time, and an unsaved room
   * only folds as it closes or reaches the limits; a 3 MB log of a few large saves was read some
   * 1,500 times in two days, 5 GB against Neon's free monthly transfer.
   */
  let compactNext =
    limits.openBytes !== undefined && loggedCount > 0 && loggedBytes >= limits.openBytes
  const folds = compactNext
  /** The save in flight; the next one waits for it, so two never claim one sequence. */
  let saving: Promise<void> = Promise.resolve()

  async function write(closing: boolean) {
    const compact =
      compactNext ||
      loggedCount >= limits.updates ||
      loggedBytes >= limits.bytes ||
      (closing && (loggedCount > 0 || pending.length > 0))
    // Updates that arrive while this save is in flight go to the next one.
    const batch = pending
    pending = []
    if (compact) {
      await store.compact(room, sequence, document.fold())
      loggedCount = 0
      loggedBytes = 0
      compactNext = false
    } else if (batch.length > 0) {
      const update = Y.mergeUpdates(batch)
      sequence += 1
      await store.append(room, sequence, update)
      loggedCount += 1
      loggedBytes += update.byteLength
    }
  }

  const log: RoomLog = {
    save({ closing = false } = {}) {
      const run = saving.then(() => write(closing))
      saving = run.catch(() => {
        compactNext = true
      })
      return run
    }
  }
  return { document, log, folds }
}
