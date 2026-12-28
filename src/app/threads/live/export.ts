import { shallowRef } from 'vue'

import { exportFigFile } from '@open-pencil/core/io/formats/fig'
import { randomHex } from '@open-pencil/std/random'

import { documentFileName } from '@/app/document/io/names'
import type { EditorStore } from '@/app/editor/active-store'

import { copiedSnapshot } from './copy'
import { snapshotOf, withThreadsCopy } from './file'
import { threadsDocumentId, withThreadsId } from './identity'
import { openThreadsRoom } from './room'

/*
 * A whole document written out as a `.fig` (01 FR-H21, 06 §2.3), with its threads or without. The
 * file is a document of its own: threads that go with it go under new IDs, so whoever opens it,
 * here or elsewhere, never shares a room with this one. The document itself is not touched.
 */

/** The document the Export as .fig dialog writes out, while it shows. */
export const exportFigFor = shallowRef<EditorStore | null>(null)

/** Opens the Export as .fig dialog for `store`. */
export function openExportFig(store: EditorStore): void {
  exportFigFor.value = store
}

/** The file a document is written out as: its name, and `.fig` or `.jam` as its kind keeps. */
export function exportFileName(store: EditorStore): string {
  return documentFileName(store.state.documentName, store.graph.documentKind)
}

/** Whether the document has threads to take along. */
export async function hasThreadsToExport(store: EditorStore): Promise<boolean> {
  const id = threadsDocumentId(store)
  if (!id) return false
  const room = openThreadsRoom(id)
  await room.ready
  return room.threads().length > 0
}

/** The document as a `.fig`: its threads copied under new IDs if `withThreads`, else none. */
export async function exportDocumentFig(
  store: EditorStore,
  withThreads: boolean
): Promise<Uint8Array> {
  const { graph } = store
  const root = graph.getNode(graph.rootId)
  const id = threadsDocumentId(store)
  let pluginData = withThreadsId(withThreadsCopy(root?.pluginData ?? [], undefined), undefined)
  if (withThreads && id) {
    const room = openThreadsRoom(id)
    await room.ready
    await room.linesReady()
    const copied = copiedSnapshot(snapshotOf(room), true)
    if (copied) pluginData = withThreadsCopy(withThreadsId(pluginData, `d_${randomHex(8)}`), copied)
  }
  // The file's root differs; every other node is the document's own, read and not written.
  const written = Object.create(Object.getPrototypeOf(graph) as object) as typeof graph
  Object.assign(written, graph)
  written.nodes = new Map(graph.nodes)
  if (root) written.nodes.set(root.id, { ...root, pluginData })
  return exportFigFile(written, {
    pageId: store.state.currentPageId,
    documentName: store.state.documentName
  })
}
