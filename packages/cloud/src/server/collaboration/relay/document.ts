import { encodeRoomReply } from '#cloud/contract'
import * as Y from 'yjs'

/*
 * A room's document as the relay holds it (fork, docs/07 §9.1): as encoded updates, never built as
 * a `Y.Doc`. Built, a design takes some fifteen times its encoded size, an object for every field
 * of every layer, and a Cloudflare object has 128 MB for both of a document's rooms: a design of
 * 4,000 layers and its threads ran out of it on every load, so neither room ever synced.
 */

/** An update this small is read whole to see whether it has a gap; a larger one is merged first. */
const SMALL_UPDATE_BYTES = 64 * 1024
/**
 * A document is built for a moment as it folds, so what was deleted leaves it, when that is sure to
 * take little memory: it is small, or it is larger but made of few items, as threads are. Another
 * keeps what was deleted.
 */
const CLEANED_BYTES = 2 * 1024 * 1024
const CLEANED_FEW_ITEMS = { items: 30_000, bytes: 16 * 1024 * 1024 }

type Deletions = ReturnType<typeof Y.createDeleteSet>
type Deletion = { clock: number; len: number }

export type RoomDocument = {
  /** An upper bound on the document's encoded size. */
  readonly bytes: number
  /** Adds a V1 update; returns whether it held anything new. Throws when it is malformed. */
  apply(update: Uint8Array): boolean
  /**
   * The part of a V1 update the document lacks (fork): a peer in step answers a newcomer with the
   * whole document, none of which makes it grow. Throws when the update is malformed.
   */
  missing(update: Uint8Array): Uint8Array
  /** Whether a V1 update adds nothing and deletes only what the document already holds. */
  onlyDeletesKnown(update: Uint8Array): boolean
  stateVector(): Uint8Array
  /** The compressed sync reply to a peer whose state vector is `stateVector`. */
  reply(stateVector: Uint8Array): Uint8Array
  /** The whole document as one V1 update, without what was deleted where it is small enough. */
  fold(): Uint8Array
  /** Calls `listener` with each update that held anything new, without what was known. */
  onUpdate(listener: (update: Uint8Array) => void): void
}

const emptyUpdate = () => Y.encodeStateAsUpdate(new Y.Doc())

/** What an update deletes, read without building any of its structs. */
function deletionsOf(update: Uint8Array, to: Map<number, number>): Deletions {
  return Y.decodeUpdate(Y.diffUpdate(update, Y.encodeStateVector(to))).ds
}

/** The last of `known`, sorted deletions, that starts at or before `clock`. */
function lastFrom(known: Deletion[], clock: number): Deletion | undefined {
  let low = 0
  let high = known.length
  while (low < high) {
    const middle = (low + high) >> 1
    if ((known[middle]?.clock ?? Number.POSITIVE_INFINITY) <= clock) low = middle + 1
    else high = middle
  }
  return known[low - 1]
}

/** Whether `held`, sorted and merged, has every deletion in `deletions`. */
function covers(held: Deletions, deletions: Deletions): boolean {
  for (const [client, items] of deletions.clients) {
    const known = held.clients.get(client) ?? []
    for (const { clock, len } of items) {
      const within = lastFrom(known, clock)
      if (!within || within.clock + within.len < clock + len) return false
    }
  }
  return true
}

/** Whether a small update holds every struct between its ends; false for one too large to read. */
function unbroken(update: Uint8Array): boolean {
  if (update.byteLength > SMALL_UPDATE_BYTES) return false
  return Y.decodeUpdate(update).structs.every((struct) => !(struct instanceof Y.Skip))
}

/** A document from its saved snapshot and the updates logged after it, all V1. */
export function openRoomDocument(
  snapshot: Uint8Array | null,
  updates: readonly Uint8Array[]
): RoomDocument {
  let base = snapshot ?? emptyUpdate()
  /** Updates after `base`, merged into it once the whole document is needed. */
  let tail: Uint8Array[] = []
  let tailBytes = 0
  /** How far each client's items are held without a gap. */
  let held = new Map<number, number>()
  /** Whether items past a gap are held, which what fills the gap then brings in. */
  let gapped = false
  let deleted = Y.createDeleteSet()
  const listeners: ((update: Uint8Array) => void)[] = []

  function whole(): Uint8Array {
    if (tail.length > 0) base = Y.mergeUpdates([base, ...tail])
    tail = []
    tailBytes = 0
    return base
  }

  /** `update` without the items held already; the update itself when it repeats none. */
  function unheld(update: Uint8Array, from = Y.parseUpdateMeta(update).from): Uint8Array {
    const repeats = [...from].some(([client, start]) => start < (held.get(client) ?? 0))
    return repeats ? Y.diffUpdate(update, Y.encodeStateVector(held)) : update
  }

  function measureHeld() {
    const state = whole()
    held = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(state))
    const { to } = Y.parseUpdateMeta(state)
    gapped = [...to].some(([client, clock]) => (held.get(client) ?? 0) < clock)
    return to
  }

  function add(update: Uint8Array): Uint8Array | null {
    const { from, to } = Y.parseUpdateMeta(update)
    const deletions = deletionsOf(update, to)
    const clock = (client: number) => held.get(client) ?? 0
    const grows = [...to].some(([client, end]) => end > clock(client))
    const deletes = !covers(deleted, deletions)
    if (!grows && !deletes) return null
    const added = unheld(update, from)
    const follows =
      !grows ||
      (!gapped && [...from].every(([client, start]) => start <= clock(client)) && unbroken(added))
    tail.push(added)
    tailBytes += added.byteLength
    if (deletes) deleted = Y.mergeDeleteSets([deleted, deletions])
    if (!follows) measureHeld()
    else for (const [client, end] of to) if (end > clock(client)) held.set(client, end)
    return added
  }

  deleted = Y.mergeDeleteSets([deletionsOf(base, measureHeld())])
  for (const update of updates) add(update)

  return {
    get bytes() {
      return base.byteLength + tailBytes
    },
    apply(update) {
      const added = add(update)
      if (!added) return false
      for (const listener of listeners) listener(added)
      return true
    },
    missing: (update) => unheld(update),
    onlyDeletesKnown(update) {
      const { from, to } = Y.parseUpdateMeta(update)
      if (![...to].every(([client, end]) => from.get(client) === end)) return false
      for (const [client, items] of deletionsOf(update, to).clients) {
        const end = held.get(client) ?? 0
        if (items.some((item) => item.clock + item.len > end)) return false
      }
      return true
    },
    stateVector: () => Y.encodeStateVector(held),
    reply: (stateVector) => encodeRoomReply(whole(), stateVector),
    fold() {
      const state = whole()
      // No more items than this: one item may count for many, as a run of text does.
      const items = [...held.values()].reduce((total, clock) => total + clock, 0)
      const few = items <= CLEANED_FEW_ITEMS.items && state.byteLength <= CLEANED_FEW_ITEMS.bytes
      if (state.byteLength > CLEANED_BYTES && !few) return state
      const built = new Y.Doc()
      Y.applyUpdate(built, state)
      base = Y.encodeStateAsUpdate(built)
      built.destroy()
      return base
    },
    onUpdate(listener) {
      listeners.push(listener)
    }
  }
}
