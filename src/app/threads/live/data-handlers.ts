import * as v from 'valibot'

import {
  threadPatchParamsSchema,
  threadRecordSchema,
  transcriptLineSchema
} from '@open-pencil/threads/protocol'

import { openThreadsRoom } from './room'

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
  async 'data.agent.get'(params) {
    const { id } = v.parse(idSchema, params)
    return { agent: (await room(params)).agent(id) }
  }
}
