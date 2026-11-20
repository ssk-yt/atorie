import * as v from 'valibot'

import { exportImage } from '@open-pencil/core/tools'
import {
  threadPatchParamsSchema,
  threadRecordSchema,
  transcriptLineSchema
} from '@open-pencil/threads/protocol'

import { makeFigmaFromStore } from '@/app/automation/bridge/figma-factory'
import { getActiveEditorStoreOrNull } from '@/app/editor/active-store'

import { threadsDocumentId } from './identity'
import { openThreadsRoom } from './room'

/** The longest edge of the anchor picture the first message carries (02 §2.11). */
const SNAPSHOT_MAX_EDGE = 1536

const snapshotSchema = v.object({
  documentId: v.string(),
  nodeIds: v.pipe(v.array(v.string()), v.maxLength(64)),
  maxEdge: v.optional(v.pipe(v.number(), v.integer(), v.minValue(64), v.maxValue(4096)))
})
const exportedSchema = v.object({ mimeType: v.string(), base64: v.string() })

const documentSchema = v.object({ documentId: v.string() })
const idSchema = v.object({ documentId: v.string(), id: v.string() })
const threadLinesSchema = v.object({ documentId: v.string(), threadId: v.string() })
const putSchema = v.object({ documentId: v.string(), record: threadRecordSchema })
const appendSchema = v.object({
  documentId: v.string(),
  threadId: v.string(),
  lines: v.array(transcriptLineSchema)
})

/** How long the Companion may wait for a document's threads to load from IndexedDB. */
async function room(params: unknown) {
  const { documentId } = v.parse(documentSchema, params)
  const opened = openThreadsRoom(documentId)
  await opened.ready
  return opened
}

/**
 * The app's answers to the Companion's `data.*` requests (03 §2.5): it reads and writes the
 * threads sync room for the Companion, which never touches Yjs itself.
 */
export const DATA_HANDLERS: Record<string, (params: unknown) => Promise<unknown>> = {
  async 'data.thread.read'(params) {
    const { id } = v.parse(idSchema, params)
    return { record: (await room(params)).thread(id) }
  },
  async 'data.thread.put'(params) {
    const { record } = v.parse(putSchema, params)
    ;(await room(params)).putThread(record)
    return { ok: true }
  },
  async 'data.thread.patch'(params) {
    const { id, patch, clear } = v.parse(threadPatchParamsSchema, params)
    const opened = await room(params)
    const record = opened.thread(id)
    if (!record) return { ok: false }
    const next = { ...record, ...patch }
    for (const field of clear) Reflect.deleteProperty(next, field)
    opened.putThread(next)
    return { ok: true }
  },
  async 'data.lines.load'(params) {
    const { threadId } = v.parse(threadLinesSchema, params)
    return { lines: (await room(params)).lines(threadId) }
  },
  async 'data.lines.append'(params) {
    const { threadId, lines } = v.parse(appendSchema, params)
    return { count: (await room(params)).appendLines(threadId, lines) }
  },
  /** The anchors as one picture, for the agent to see what the thread is about (FR-B07). */
  async 'canvas.snapshot'(params) {
    const { documentId, nodeIds, maxEdge } = v.parse(snapshotSchema, params)
    const store = getActiveEditorStoreOrNull()
    if (!store || threadsDocumentId(store) !== documentId) return { images: [] }
    const present = nodeIds.filter((id) => store.graph.getNode(id))
    if (present.length === 0) return { images: [] }
    const result: unknown = await exportImage.execute(makeFigmaFromStore(store), {
      ids: present,
      format: 'WEBP',
      scale: 1,
      maxEdge: maxEdge ?? SNAPSHOT_MAX_EDGE
    })
    const exported = v.safeParse(exportedSchema, result)
    if (!exported.success) return { images: [] }
    return { images: [{ mediaType: exported.output.mimeType, data: exported.output.base64 }] }
  },
  async 'data.agent.get'(params) {
    const { id } = v.parse(idSchema, params)
    return { agent: (await room(params)).agent(id) }
  }
}
