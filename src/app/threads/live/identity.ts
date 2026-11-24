import { useStorage } from '@vueuse/core'
import * as v from 'valibot'
import { ref } from 'vue'

import type { PluginDataEntry } from '@open-pencil/scene-graph'
import {
  jsonPluginDataField,
  readPluginData,
  withPluginData
} from '@open-pencil/scene-graph/plugin-data'
import { randomHex } from '@open-pencil/std/random'

import type { EditorStore } from '@/app/editor/active-store'

const threadsIdSchema = v.pipe(v.string(), v.regex(/^d_[0-9a-f]{16}$/))
const threadsDocumentSchema = v.object({ id: threadsIdSchema })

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

/**
 * Cloud documents copied from this machine, by their Cloud ID: the threads ID each was given
 * (06 §2.5). The copy came with its source's ID; this one wins here even before the copy's own
 * file says it, so the two never share threads on this machine.
 */
const copiedIds = useStorage<Record<string, string>>('openfigma:threads-copies', {}, undefined, {
  serializer: {
    read: (raw) => {
      const parsed = v.safeParse(
        v.pipe(v.string(), v.parseJson(), v.record(v.string(), threadsIdSchema)),
        raw
      )
      return parsed.success ? parsed.output : {}
    },
    write: (value) => JSON.stringify(value)
  }
})

/** The threads ID this machine gave a Cloud copy, if `store` shows one. */
export function copiedThreadsId(store: EditorStore): string | null {
  const binding = store.getStorageBinding()
  return binding ? (copiedIds.value[binding.documentId] ?? null) : null
}

/** Gives the Cloud document `cloudDocumentId`, a copy just made, its own threads ID. */
export function giveCopyThreadsId(cloudDocumentId: string, threadsId: string): void {
  copiedIds.value = { ...copiedIds.value, [cloudDocumentId]: threadsId }
}

/**
 * A tab took another document, as opening a file into it does: what reads its threads ID reads it
 * again, the graph itself not being reactive.
 */
export function threadsDocumentReplaced(): void {
  given.value += 1
}

/** The ID a document's threads are kept under, or null when it has none yet. */
export function threadsDocumentId(store: EditorStore): string | null {
  void given.value
  const copied = copiedThreadsId(store)
  if (copied) return copied
  return fileThreadsId(store)
}

/** The threads ID the document's own file names. */
function fileThreadsId(store: EditorStore): string | null {
  const root = store.graph.getNode(store.graph.rootId)
  return readPluginData(root?.pluginData, threadsDocumentField)?.id ?? null
}

/** A document's plugin data naming `id` as its threads, or none for `undefined`. */
export function withThreadsId(pluginData: readonly PluginDataEntry[], id: string | undefined) {
  return withPluginData(pluginData, threadsDocumentField, id === undefined ? undefined : { id })
}

/** Writes the threads ID into the document, as comments are kept: outside the undo history. */
export function writeThreadsId(store: EditorStore, id: string): void {
  const root = store.graph.getNode(store.graph.rootId)
  if (root)
    store.graph.updateNode(root.id, {
      pluginData: withPluginData(root.pluginData, threadsDocumentField, { id })
    })
  given.value += 1
}

/** A copy's file names the threads ID this machine gave it, so every machine reads that one. */
export function settleCopiedThreadsId(store: EditorStore): void {
  const copied = copiedThreadsId(store)
  if (copied && fileThreadsId(store) !== copied) writeThreadsId(store, copied)
}

/**
 * The ID a document's threads are kept under, written into the document the first time a thread
 * starts, as comments are: outside the undo history, saved with the file (06 §2.3).
 */
export function ensureThreadsDocumentId(store: EditorStore): string {
  const existing = threadsDocumentId(store)
  if (existing) return existing
  const id = `d_${randomHex(8)}`
  writeThreadsId(store, id)
  return id
}
