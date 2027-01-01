import * as v from 'valibot'

import { exportImage } from '@open-pencil/core/tools'
import { readComments } from '@open-pencil/scene-graph/comments'
import {
  linesAppendParamsSchema,
  linesLostParamsSchema,
  parseRestoresSince,
  RPC_ERROR,
  RPCError,
  threadPatchParamsSchema,
  threadRecordSchema,
  type ThreadRecord
} from '@open-pencil/threads/protocol'

import { makeFigmaFromStore } from '@/app/automation/bridge/figma-factory'

import { getBlobBase64, putBlobBase64 } from './blobs'
import { companionFrameBytes, linesToCarry } from './carry'
import { threadsDocumentStore } from './documents'
import { silentFor } from './liveness'
import { openThreadsRoom } from './room'
import { isInStep, requireInStep } from './step'

/** The longest edge of the anchor picture the first message carries (02 §2.11). */
const SNAPSHOT_MAX_EDGE = 1536

const snapshotSchema = v.object({
  documentId: v.string(),
  nodeIds: v.pipe(v.array(v.string()), v.maxLength(64)),
  maxEdge: v.optional(v.pipe(v.number(), v.integer(), v.minValue(64), v.maxValue(4096)))
})
const exportedSchema = v.object({ mimeType: v.string(), base64: v.string() })

const documentSchema = v.object({ documentId: v.string() })
const sha256Schema = v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/))
const blobPutSchema = v.object({
  documentId: v.optional(v.string()),
  sha256: sha256Schema,
  mediaType: v.string(),
  data: v.string()
})
const blobGetSchema = v.object({ documentId: v.optional(v.string()), sha256: sha256Schema })
const layersSchema = v.object({
  documentId: v.string(),
  nodeIds: v.pipe(v.array(v.string()), v.maxLength(256))
})
const commentsSchema = v.object({
  documentId: v.string(),
  ids: v.pipe(v.array(v.string()), v.maxLength(64))
})
/** Comment text without its mention links, as a quote reads it. */
const plainComment = (body: string) => body.replace(/\[(@[^\]]+)\]\([^)]*\)/g, '$1')

/** The editor of the document the Companion asks about, in front or in another tab. */
function storeFor(documentId: string) {
  return threadsDocumentStore(documentId) ?? null
}
const idSchema = v.object({ documentId: v.string(), id: v.string() })
const peerSchema = v.object({ documentId: v.string(), peer: v.string() })
const threadLinesSchema = v.object({ documentId: v.string(), threadId: v.string() })
const putSchema = v.object({ documentId: v.string(), record: threadRecordSchema })

/**
 * Refuses a write for a run that no longer holds the thread's lock (03 §2.7), decided on the room
 * as it is now: another machine took it over, or the lock is no one's since.
 */
function requireLock(record: ThreadRecord | null, run: string | undefined) {
  if (run === undefined || record?.runner?.run === run) return
  throw new RPCError(RPC_ERROR.locked, 'Another run holds this thread', { runner: record?.runner })
}

/** How long the Companion may wait for a document's threads to load from IndexedDB. */
async function room(params: unknown) {
  const { documentId } = v.parse(documentSchema, params)
  const opened = openThreadsRoom(documentId)
  await opened.ready
  return opened
}

/** The room, for reading or writing what the lock guards: only while in step with it. */
async function steppedRoom(params: unknown) {
  requireInStep(v.parse(documentSchema, params).documentId)
  return room(params)
}

/**
 * The app's answers to the Companion's `data.*` requests (03 §2.5): it reads and writes the
 * threads sync room for the Companion, which never touches Yjs itself.
 */
export const DATA_HANDLERS: Record<string, (params: unknown) => Promise<unknown>> = {
  async 'data.thread.read'(params) {
    const { id } = v.parse(idSchema, params)
    return { record: (await steppedRoom(params)).thread(id) }
  },
  async 'data.thread.put'(params) {
    const { record } = v.parse(putSchema, params)
    ;(await steppedRoom(params)).putThread(record)
    return { ok: true }
  },
  async 'data.thread.patch'(params) {
    const { id, patch, clear, run } = v.parse(threadPatchParamsSchema, params)
    const opened = await steppedRoom(params)
    const record = opened.thread(id)
    if (!record) return { ok: false }
    requireLock(record, run)
    const next = { ...record, ...patch }
    for (const field of clear) Reflect.deleteProperty(next, field)
    opened.putThread(next)
    return { ok: true }
  },
  /** How long a page has been silent in the document's threads room (03 §2.7, takeover). */
  async 'data.peer.silence'(params) {
    const { documentId, peer } = v.parse(peerSchema, params)
    // Out of reach of the room, everyone looks silent: none of them may lose a thread for it.
    return { silentMs: isInStep(documentId) ? silentFor(peer, documentId) : 0 }
  },
  async 'data.lines.load'(params) {
    const { threadId } = v.parse(threadLinesSchema, params)
    const opened = await room(params)
    // Never part of a conversation: the CLI would resume as if the rest had not been said.
    await opened.linesReady(threadId)
    return { lines: linesToCarry(opened.lines(threadId), companionFrameBytes()) }
  },
  async 'data.lines.append'(params) {
    const { threadId, lines, run } = v.parse(linesAppendParamsSchema, params)
    const opened = await steppedRoom(params)
    // Earlier lines kept in Cloud are not waited for: new ones go after them whatever they say, and
    // a slow read of them would hold up what the agent says until the Companion gives up.
    requireLock(opened.thread(threadId), run)
    return { count: opened.appendLines(threadId, lines) }
  },
  /** A run that lost its lock leaves only what the machine that took it had (03 §2.7). */
  async 'data.lines.lost'(params) {
    const { threadId, runId, after } = v.parse(linesLostParamsSchema, params)
    const opened = await steppedRoom(params)
    await opened.linesReady(threadId)
    return { count: opened.yieldRun(threadId, runId, after) }
  },
  /**
   * The design's restores since the thread's last run, for the run about to start (06 §2.4); a
   * thread that never ran has nothing to catch up on.
   */
  async 'data.restores.since'(params) {
    const { threadId } = parseRestoresSince(params)
    const opened = await room(params)
    const last = opened.runs(threadId).at(-1)?.startedAt
    return { restores: last ? opened.restores().filter((restore) => restore.at > last) : [] }
  },
  /** The anchors as one picture, for the agent to see what the thread is about (FR-B07). */
  async 'canvas.snapshot'(params) {
    const { documentId, nodeIds, maxEdge } = v.parse(snapshotSchema, params)
    const store = storeFor(documentId)
    if (!store) return { images: [] }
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
  /** Bytes a message attached or the Companion moved out of a transcript (06 §1.4). */
  async 'data.blob.put'(params) {
    const { documentId, sha256, mediaType, data } = v.parse(blobPutSchema, params)
    await putBlobBase64(sha256, mediaType, data, documentId)
    // Kept on this device; Cloud documents will upload them (`uploaded`).
    return { ok: true, uploaded: false }
  },
  async 'data.blob.get'(params) {
    const { documentId, sha256 } = v.parse(blobGetSchema, params)
    return (await getBlobBase64(sha256, documentId)) ?? { missing: true }
  },
  /** The layers a message is about, for the table the agent gets (03 §2.4). */
  async 'canvas.layers.read'(params) {
    const { documentId, nodeIds } = v.parse(layersSchema, params)
    const store = storeFor(documentId)
    if (!store) return { layers: [] }
    const layers = nodeIds.flatMap((id) => {
      const node = store.graph.getNode(id)
      return node ? [{ id, name: node.name, type: node.type }] : []
    })
    return { layers }
  },
  /** The comments a message points to with `#`, for the quotes the agent gets (03 §2.4). */
  async 'data.comments.read'(params) {
    const { documentId, ids } = v.parse(commentsSchema, params)
    const store = storeFor(documentId)
    if (!store) return { comments: [] }
    const threads = readComments(store.graph)
    const comments = ids.flatMap((id) => {
      const thread = threads.find((candidate) => candidate.id === id && !candidate.deleted)
      if (!thread) return []
      const layer = thread.nodeName ?? undefined
      return [
        { id, author: thread.author, text: plainComment(thread.text), ...(layer ? { layer } : {}) }
      ]
    })
    return { comments }
  },
  /** The document's thread rules, as a run starts (03 §2.5, the hop limit). */
  async 'data.config.get'(params) {
    return { config: (await room(params)).config() }
  },
  async 'data.agent.get'(params) {
    const { id } = v.parse(idSchema, params)
    const opened = await room(params)
    const agent = opened.agent(id)
    // What the document adds to the agent's instructions comes after them (issue #5).
    const prompt = agent ? opened.agentPrompt(agent.id).trim() : ''
    if (!agent || !prompt) return { agent }
    return {
      agent: {
        ...agent,
        instructions: `${agent.instructions}\n\n# この文書での追加の指示\n${prompt}`
      }
    }
  }
}
