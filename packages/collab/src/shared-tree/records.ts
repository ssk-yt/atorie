import {
  readOrderKey,
  readPage,
  readParentEntries,
  writeOrderKey,
  writePage,
  writeParentEntry,
  type YNodes
} from './fields'

/**
 * Where a room records its layer tree: each layer's parent entries, order key and page. A room that
 * holds every layer keeps them in the layers' maps (`nodeTreeRecords`); one that holds only what
 * changed keeps them beside the changed fields (`changes/room.ts`).
 */
export interface TreeRecords {
  has(layerId: string): boolean
  /** A layer's parent entries, or undefined when there are none yet. */
  entriesOf(layerId: string): Map<string, number> | undefined
  setEntry(layerId: string, parentId: string, counter: number): void
  orderKeyOf(layerId: string): string | undefined
  /**
   * Whether the room itself holds the layer's order key, where `orderKeyOf` may answer from the
   * file everyone opened; a room that always does leaves this out.
   */
  holdsOrderKey?(layerId: string): boolean
  setOrderKey(layerId: string, orderKey: string): void
  pageOf(layerId: string): string | undefined
  setPage(layerId: string, pageId: string): void
  /**
   * Whether only a moved layer's own page is recorded, not those of the layers under it, which a
   * room without them would otherwise take in with every move of a large frame.
   */
  readonly pagesOfMovedOnly?: boolean
}

/** The tree as the layers' own maps record it. */
export function nodeTreeRecords(ynodes: YNodes): TreeRecords {
  return {
    has: (id) => ynodes.has(id),
    entriesOf(id) {
      const ynode = ynodes.get(id)
      return ynode && readParentEntries(ynode)
    },
    setEntry(id, parentId, counter) {
      const ynode = ynodes.get(id)
      if (ynode) writeParentEntry(ynode, parentId, counter)
    },
    orderKeyOf(id) {
      const ynode = ynodes.get(id)
      return ynode && readOrderKey(ynode)
    },
    setOrderKey(id, orderKey) {
      const ynode = ynodes.get(id)
      if (ynode) writeOrderKey(ynode, orderKey)
    },
    pageOf(id) {
      const ynode = ynodes.get(id)
      return ynode && readPage(ynode)
    },
    setPage(id, pageId) {
      const ynode = ynodes.get(id)
      if (ynode) writePage(ynode, pageId)
    }
  }
}
