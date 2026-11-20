import * as v from 'valibot'
import { ref } from 'vue'

import {
  jsonPluginDataField,
  readPluginData,
  withPluginData
} from '@open-pencil/scene-graph/plugin-data'
import { randomHex } from '@open-pencil/std/random'

import type { EditorStore } from '@/app/editor/active-store'

const threadsDocumentSchema = v.object({ id: v.pipe(v.string(), v.regex(/^d_[0-9a-f]{16}$/)) })

/** Which threads a document has: the ID its threads are kept under, on the DOCUMENT node. */
const threadsDocumentField = jsonPluginDataField(
  'threadsDocument',
  'bookkeeping',
  threadsDocumentSchema
)

/**
 * Counts IDs given out, so what reads a document's ID hears of a new one: the graph itself is not
 * reactive.
 */
const given = ref(0)

/** The ID a document's threads are kept under, or null when it has none yet. */
export function threadsDocumentId(store: EditorStore): string | null {
  void given.value
  const root = store.graph.getNode(store.graph.rootId)
  return readPluginData(root?.pluginData, threadsDocumentField)?.id ?? null
}

/**
 * The ID a document's threads are kept under, written into the document the first time a thread
 * starts, as comments are: outside the undo history, saved with the file (06 §2.3).
 */
export function ensureThreadsDocumentId(store: EditorStore): string {
  const existing = threadsDocumentId(store)
  if (existing) return existing
  const id = `d_${randomHex(8)}`
  const root = store.graph.getNode(store.graph.rootId)
  if (root)
    store.graph.updateNode(root.id, {
      pluginData: withPluginData(root.pluginData, threadsDocumentField, { id })
    })
  given.value += 1
  return id
}
