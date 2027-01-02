import { isPlainObject } from 'es-toolkit'
import * as Y from 'yjs'

import { readCounter } from '../shared-tree/fields'
import type { TreeRecords } from '../shared-tree/records'

/**
 * A room that holds only what changed since its document's stored file.
 *
 * Everyone in the room opened that file, so a layer nobody touched is not in the room, and the room
 * grows with what people edit rather than with the document. The file they opened may be any
 * revision the room was saved as since: what the room holds is each changed field's latest value,
 * so laying it over a file that has some of it already ends at the same document.
 *
 * One flat map holds an entry per layer and field, keyed `<layer id>\n<entry>`. A map of its own
 * per layer, as rooms that hold every layer have, would be made by whoever touches the layer first,
 * and two people who do so at once would each make one, of which Yjs keeps one and drops the
 * other with every edit in it.
 *
 * - `name`: a field's value, as someone set it.
 * - `=`: all the fields of a layer others may not have, as one value: one made here, or one copied
 *   in from a file that others' files number otherwise. A field set on its own wins over it. One
 *   entry rather than one a field, as an entry taken out of a room leaves its key behind.
 * - `^parent id`: the move counter of a parent the layer was put under; `%` its order key, and
 *   `@` its page.
 * - `+name`: the layer's source metadata counts the field as edited.
 * - `!`: whether the layer is `new` to the room, which then holds all of it, or `gone`.
 * - `*`: the room holds every layer under this one (`claim` in `changes/sync.ts`).
 */
export const CHANGES_MAP = 'changes'
const SEPARATOR = '\n'

const BULK = '='
const PARENT = '^'
const ORDER_KEY = '%'
const PAGE = '@'
const EDITED = '+'
const STATE = '!'
const WHOLE = '*'
const PLACE_MARKS = new Set([PARENT, ORDER_KEY, PAGE])
const MARKS = new Set([BULK, PARENT, ORDER_KEY, PAGE, EDITED, STATE, WHOLE])

export type LayerState = 'new' | 'gone'

/** Whether a touched layer's fields include all of them at once. */
export const setsWhole = (fields: ReadonlySet<string>) => fields.has(BULK)

type YChanges = Y.Map<unknown>

/** What one batch of the room's changes touched: each layer, and the fields set on it. */
export type ChangedLayers = Map<string, Set<string>>

export type ChangeRoom = ReturnType<typeof openChangeRoom>

/** Reads and writes the changes of `ydoc`. Writes belong in the edit's transaction. */
export function openChangeRoom(ydoc: Y.Doc) {
  const changes: YChanges = ydoc.getMap(CHANGES_MAP)
  /** Each layer's entries, as a flat map cannot be asked for one layer's. */
  const byLayer = new Map<string, Set<string>>()

  const keyOf = (layerId: string, entry: string) => `${layerId}${SEPARATOR}${entry}`
  function split(key: string): [string, string] | null {
    const at = key.indexOf(SEPARATOR)
    return at > 0 && at < key.length - 1 ? [key.slice(0, at), key.slice(at + 1)] : null
  }
  function index(layerId: string, entry: string) {
    let entries = byLayer.get(layerId)
    if (!entries) byLayer.set(layerId, (entries = new Set()))
    entries.add(entry)
  }
  function unindex(layerId: string, entry: string) {
    const entries = byLayer.get(layerId)
    if (entries?.delete(entry) && entries.size === 0) byLayer.delete(layerId)
  }

  const get = (layerId: string, entry: string) => changes.get(keyOf(layerId, entry))
  const has = (layerId: string, entry: string) => byLayer.get(layerId)?.has(entry) ?? false
  function set(layerId: string, entry: string, value: unknown) {
    changes.set(keyOf(layerId, entry), value)
    index(layerId, entry)
  }
  /** The names of a layer's entries with `mark`, without it. */
  function marked(layerId: string, mark: string): string[] {
    return [...(byLayer.get(layerId) ?? [])]
      .filter((entry) => entry.startsWith(mark))
      .map((entry) => entry.slice(mark.length))
  }
  const isField = (entry: string) => !MARKS.has(entry.charAt(0))

  /** Reads every entry again, as for a peer that follows before its observers ran. */
  function reindex() {
    byLayer.clear()
    for (const key of changes.keys()) {
      const parts = split(key)
      if (parts) index(...parts)
    }
  }
  reindex()

  /** Follows the entries a transaction set or took out, and says which layers' were set. */
  function follow(event: Y.YMapEvent<unknown>): ChangedLayers {
    const touched: ChangedLayers = new Map()
    for (const [key, change] of event.changes.keys) {
      const parts = split(key)
      if (!parts) continue
      const [layerId, entry] = parts
      // Entries leave a room once a stored file holds them (`trim`), which changes no layer.
      if (change.action === 'delete') {
        unindex(layerId, entry)
        continue
      }
      index(layerId, entry)
      let fields = touched.get(layerId)
      if (!fields) touched.set(layerId, (fields = new Set()))
      if (isField(entry) || entry === BULK) fields.add(entry)
    }
    return touched
  }

  const stateOf = (layerId: string): LayerState | undefined => {
    const state = get(layerId, STATE)
    return state === 'new' || state === 'gone' ? state : undefined
  }

  return {
    ydoc,
    changes,
    follow,
    reindex,
    stateOf,
    layers: (): string[] => [...byLayer.keys()],
    get entryCount() {
      return changes.size
    },
    holds: (layerId: string) => byLayer.has(layerId),
    fieldNames: (layerId: string) => [...(byLayer.get(layerId) ?? [])].filter(isField),
    fields: (layerId: string, names: Iterable<string>): [string, unknown][] =>
      [...names]
        .filter((name) => has(layerId, name))
        .map((name) => [name, get(layerId, name)] as [string, unknown]),
    setField: (layerId: string, name: string, value: unknown) => set(layerId, name, value),
    /** Every field of a layer the room holds all of, before what was set on it since. */
    bulk(layerId: string): [string, unknown][] {
      const fields = get(layerId, BULK)
      return isPlainObject(fields) ? Object.entries(fields) : []
    },
    setBulk: (layerId: string, fields: Record<string, unknown>) => set(layerId, BULK, fields),
    hasBulk: (layerId: string) => has(layerId, BULK),
    clearFields(layerId: string) {
      for (const entry of byLayer.get(layerId) ?? []) {
        if (!isField(entry)) continue
        changes.delete(keyOf(layerId, entry))
        unindex(layerId, entry)
      }
    },
    editedFields: (layerId: string) => marked(layerId, EDITED),
    markEdited(layerId: string, name: string) {
      if (!has(layerId, EDITED + name)) set(layerId, EDITED + name, true)
    },
    /** Written anew each time a layer is made, so it leaves the room with the fields it says to take. */
    setState: (layerId: string, state: LayerState) => set(layerId, STATE, state),
    isWhole: (layerId: string) => get(layerId, WHOLE) === true,
    setWhole(layerId: string) {
      if (get(layerId, WHOLE) !== true) set(layerId, WHOLE, true)
    },
    wholeLayers: () => [...byLayer.keys()].filter((id) => get(id, WHOLE) === true),
    /**
     * Takes out of the layers it is said to what a stored file holds, which is every entry of
     * `state`, a state vector of the room. Where a layer sits stays: a file says under which
     * layer, but not how the moves that led there rank, or the order keys its siblings have here.
     */
    trim(state: Uint8Array, stored: (layerId: string) => boolean) {
      const clocks = Y.decodeStateVector(state)
      const isIn = (layerId: string, entry: string) => {
        const id = changes._map.get(keyOf(layerId, entry))?.id
        return id !== undefined && id.clock < (clocks.get(id.client) ?? 0)
      }
      for (const layerId of byLayer.keys()) {
        if (!stored(layerId)) continue
        const entries = byLayer.get(layerId) ?? new Set<string>()
        const gone = stateOf(layerId) === 'gone'
        // Someone touched a layer since it was deleted; it stays deleted until that is stored too.
        if (gone && [...entries].some((entry) => !isIn(layerId, entry))) continue
        for (const entry of entries) {
          if (!isIn(layerId, entry) || (!gone && PLACE_MARKS.has(entry.charAt(0)))) continue
          changes.delete(keyOf(layerId, entry))
          unindex(layerId, entry)
        }
      }
    },
    /** The parents a layer was put under, as far as the room holds them. */
    parentsOf(layerId: string): Map<string, number> | undefined {
      const entries = new Map<string, number>()
      for (const parentId of marked(layerId, PARENT)) {
        const counter = readCounter(get(layerId, PARENT + parentId))
        if (counter !== undefined) entries.set(parentId, counter)
      }
      return entries.size > 0 ? entries : undefined
    },
    setParent(layerId: string, parentId: string, counter: number) {
      if (get(layerId, PARENT + parentId) !== counter) set(layerId, PARENT + parentId, counter)
    },
    orderKeyOf(layerId: string): string | undefined {
      const key = get(layerId, ORDER_KEY)
      return typeof key === 'string' && key.length > 0 ? key : undefined
    },
    setOrderKey: (layerId: string, orderKey: string) => set(layerId, ORDER_KEY, orderKey),
    pageOf(layerId: string): string | undefined {
      const page = get(layerId, PAGE)
      return typeof page === 'string' && page.length > 0 ? page : undefined
    },
    setPage: (layerId: string, pageId: string) => set(layerId, PAGE, pageId)
  }
}

/** What a layer the room says nothing of sits under: the peer's own tree, as its file had it. */
type OwnTree = {
  has(layerId: string): boolean
  entriesOf(layerId: string): ReadonlyMap<string, number> | undefined
  orderKeyOf(layerId: string): string | undefined
}

/**
 * The layer tree as a room of changes records it: where the room has nothing for a layer, it sits
 * where the file everyone opened has it.
 */
export function changeTreeRecords(room: ChangeRoom, own: () => OwnTree): TreeRecords {
  return {
    pagesOfMovedOnly: true,
    has: (id) => room.stateOf(id) !== 'gone' && (room.holds(id) || own().has(id)),
    entriesOf(id) {
      const entries = room.parentsOf(id) ?? own().entriesOf(id)
      return entries && new Map(entries)
    },
    setEntry(id, parentId, counter) {
      // The parents it had before go along, so everyone falls back to the same one.
      if (!room.parentsOf(id)) {
        for (const [before, was] of own().entriesOf(id) ?? []) room.setParent(id, before, was)
      }
      room.setParent(id, parentId, counter)
    },
    orderKeyOf: (id) => room.orderKeyOf(id) ?? own().orderKeyOf(id),
    holdsOrderKey: (id) => room.orderKeyOf(id) !== undefined,
    setOrderKey: (id, orderKey) => room.setOrderKey(id, orderKey),
    pageOf: (id) => room.pageOf(id),
    setPage: (id, pageId) => room.setPage(id, pageId)
  }
}
