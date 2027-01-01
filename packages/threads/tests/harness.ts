import { RPC_ERROR, RPCError } from '#threads/protocol/errors'
import type { DocRestore } from '#threads/protocol/restores'
import {
  linesAppendParamsSchema,
  linesLostParamsSchema,
  threadPatchParamsSchema,
  threadRecordSchema,
  type AgentDef,
  type ThreadNotification,
  type ThreadRecord,
  type TranscriptLine
} from '#threads/protocol/schema'
import { scriptedRunner, type Script } from '#threads/runners/scripted'
import type { SessionOptions, TurnInput } from '#threads/runners/types'
import {
  createThreadService,
  type DocumentChannel,
  type ThreadServiceOptions
} from '#threads/threads/service'
import * as v from 'valibot'

export const DOC = 'doc-1'
export const AGENT: AgentDef = {
  id: 'a_00000001',
  name: 'designer',
  description: 'test',
  color: '#7c3aed',
  runtime: 'claude',
  model: 'scripted-large',
  effort: 'medium',
  mode: 'auto',
  abilities: ['read', 'edit'],
  skills: [],
  orchestrates: false,
  replyPolicy: 'never',
  maxTurns: 40,
  instructions: 'You design.',
  updatedBy: 'test',
  updatedAt: '2026-11-20T00:00:00.000Z'
}

/** What an app out of step with the room refuses: reading or writing what the lock guards. */
const OUT_OF_STEP_METHODS = new Set([
  'data.thread.read',
  'data.thread.put',
  'data.thread.patch',
  'data.lines.append',
  'data.lines.lost'
])

const documentParams = v.object({
  documentId: v.string(),
  id: v.optional(v.string()),
  threadId: v.optional(v.string())
})
const putParams = v.object({ record: threadRecordSchema })
const blobParams = v.object({ sha256: v.string(), mediaType: v.string(), data: v.string() })

/** Refuses a write for a run that no longer holds the thread's lock, as the app does. */
function requireLock(record: ThreadRecord | undefined, run: string | undefined) {
  if (run !== undefined && record?.runner?.run !== run)
    throw new RPCError(RPC_ERROR.locked, 'Another run holds the lock', { runner: record?.runner })
}

/** `data.thread.patch`, refused for a run that no longer holds the lock. */
function patchThread(threads: Map<string, ThreadRecord>, id: string, sent: unknown) {
  const { patch, clear, run } = v.parse(threadPatchParamsSchema, sent)
  const record = threads.get(id)
  if (!record) return { ok: false }
  requireLock(record, run)
  const next: ThreadRecord = { ...record, ...patch }
  for (const field of clear) Reflect.deleteProperty(next, field)
  threads.set(id, next)
  return { ok: true }
}

/** `data.lines.append`, refused for a run that lost the lock, and `data.lines.lost`. */
function writeLines(
  method: string,
  sent: unknown,
  threads: Map<string, ThreadRecord>,
  lines: Map<string, TranscriptLine[]>
) {
  if (method === 'data.lines.lost') {
    const lost = v.parse(linesLostParamsSchema, sent)
    const kept = linesAfterLoss(lines.get(lost.threadId) ?? [], lost.runId, lost.after)
    lines.set(lost.threadId, kept)
    return { count: kept.length }
  }
  const appended = v.parse(linesAppendParamsSchema, sent)
  requireLock(threads.get(appended.threadId), appended.run)
  const list = lines.get(appended.threadId) ?? []
  for (const line of appended.lines) list.push(line)
  lines.set(appended.threadId, list)
  return { count: list.length }
}

/** Fails the write while the app is set to (`failing`). */
function failAppend(failing: { appends: number }) {
  if (failing.appends === 0) return
  failing.appends -= 1
  throw new Error('The app did not answer data.lines.append')
}

/** What a run that lost its lock leaves, as the app's room does (`data.lines.lost`). */
export function linesAfterLoss(
  lines: TranscriptLine[],
  runId: string,
  after: string | undefined
): TranscriptLine[] {
  const cut = after === undefined ? -1 : lines.findIndex((line) => line.uuid === after)
  return lines.flatMap((line, index) => {
    if (index <= cut || line.runId !== runId || line.notice) return [line]
    if (line.author === undefined) return []
    return [{ ...line, raw: '{"type":"system"}', notice: { kind: 'unanswered' as const } }]
  })
}

/** The fake app's blobs, layers and comments, as `data.blob.*` and the readers answer. */
function attachmentAnswer(
  method: string,
  sent: unknown,
  blobs: Map<string, { mediaType: string; data: string }>
): unknown {
  switch (method) {
    case 'data.blob.put': {
      const blob = v.parse(blobParams, sent)
      blobs.set(blob.sha256, { mediaType: blob.mediaType, data: blob.data })
      return { ok: true, uploaded: false }
    }
    case 'data.blob.get': {
      const { sha256 } = v.parse(v.object({ sha256: v.string() }), sent)
      return blobs.get(sha256) ?? { missing: true }
    }
    case 'canvas.layers.read': {
      const { nodeIds } = v.parse(v.object({ nodeIds: v.array(v.string()) }), sent)
      return {
        layers: nodeIds.map((nodeId) => ({
          id: nodeId,
          name: 'Button | Primary',
          type: 'FRAME'
        }))
      }
    }
    case 'data.comments.read': {
      const { ids } = v.parse(v.object({ ids: v.array(v.string()) }), sent)
      return {
        comments: ids.map((commentId) => ({
          id: commentId,
          author: 'mika',
          text: 'The contrast is low\non dark backgrounds',
          layer: 'Button'
        }))
      }
    }
    default:
      return null
  }
}

/**
 * The app's side of `data.*`, kept in memory: what the threads sync room would hold. Every request
 * goes through JSON first, as it does over the socket, so a field sent as `undefined` is lost here too.
 */
export function fakeApp() {
  const threads = new Map<string, ThreadRecord>()
  const lines = new Map<string, TranscriptLine[]>()
  const blobs = new Map<string, { mediaType: string; data: string }>()
  // How long each peer has been silent in the threads room, as `data.peer.silence` answers.
  const silence = new Map<string, number>()
  // While set, the app's copy is out of step with the room and refuses what touches the lock.
  const step = { out: false }
  // How many of the next writes of lines the app fails, as while its page is stalled.
  const failing = { appends: 0 }
  // The restores since each thread's last run, as `data.restores.since` answers.
  const restores: DocRestore[] = []
  const channel: DocumentChannel = {
    async request(method, params) {
      if (step.out && OUT_OF_STEP_METHODS.has(method))
        throw new RPCError(RPC_ERROR.outOfStep, 'Not in step with the threads room')
      // Serialized and read back, as the socket does: structuredClone would keep `undefined`.
      const sent = v.parse(v.pipe(v.string(), v.parseJson()), JSON.stringify(params))
      const { id = '', threadId = '' } = v.parse(documentParams, sent)
      const attached = attachmentAnswer(method, sent, blobs)
      if (attached) return attached
      switch (method) {
        case 'canvas.snapshot':
          return { images: [{ mediaType: 'image/webp', data: 'UklGRg==' }] }
        case 'data.peer.silence': {
          const { peer } = v.parse(v.object({ peer: v.string() }), sent)
          return { silentMs: silence.get(peer) ?? 0 }
        }
        case 'data.agent.get':
          return { agent: id === AGENT.id ? AGENT : null }
        case 'data.thread.put': {
          const { record } = v.parse(putParams, sent)
          threads.set(record.id, record)
          return { ok: true }
        }
        case 'data.thread.read':
          return { record: threads.get(id) ?? null }
        case 'data.thread.patch':
          return patchThread(threads, id, sent)
        case 'data.lines.load':
          return { lines: lines.get(threadId) ?? [] }
        case 'data.restores.since':
          return { restores }
        case 'data.lines.append':
          failAppend(failing)
          return writeLines(method, sent, threads, lines)
        case 'data.lines.lost':
          return writeLines(method, sent, threads, lines)
        default:
          throw new Error(`unexpected ${method}`)
      }
    }
  }
  return { threads, lines, blobs, silence, step, failing, restores, channel }
}

export function setup(
  script: Script = () => [{ say: 'Done: the button is blue.' }],
  extra: Partial<ThreadServiceOptions> = {}
) {
  const app = fakeApp()
  const notifications: ThreadNotification[] = []
  // What each turn ran with: its process's options and its message.
  const inputs: (SessionOptions & TurnInput)[] = []
  const opened: SessionOptions[] = []
  const runner = scriptedRunner(script, { stepMs: 1 })
  const service = createThreadService({
    runner: {
      models: runner.models,
      open: (session) => {
        opened.push(session)
        const process = runner.open(session)
        return {
          ...process,
          send: (turn) => {
            inputs.push({ ...session, ...turn })
            return process.send(turn)
          }
        }
      }
    },
    channel: (documentId) => (documentId === DOC ? app.channel : null),
    broadcast: (notification) => notifications.push(notification),
    workRoot: '/tmp/atorie-threads-test',
    mcp: { url: 'http://127.0.0.1:7600/mcp', token: 'secret' },
    peer: { peer: 'p1', user: 'sskyt' },
    readOnlyTools: async () => new Set(['get_selection']),
    // Each turn starts its own process unless a test keeps it up.
    grace: { visible: 0, hidden: 0, closed: 0 },
    ...extra
  })
  return { app, notifications, inputs, opened, service }
}

export async function settle(notifications: ThreadNotification[], count = 1) {
  const ended = () =>
    notifications.filter(
      (n) =>
        n.method === 'thread.state' && (n.params.state === 'complete' || n.params.state === 'error')
    ).length
  while (ended() < count) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 5)
    })
  }
}

export const ID = 't_0123456789abcdef'
