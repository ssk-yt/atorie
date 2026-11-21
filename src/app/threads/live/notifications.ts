import * as v from 'valibot'

import { runTriggerSchema, threadIdSchema } from '@open-pencil/threads/protocol'

import { useCollabIdentity } from '@/app/collab/identity'
import type { CompanionClient } from '@/app/threads/companion/client'

import { toolDetail, toolName } from './display'
import type { ThreadsRoom } from './room'
import { beginRun, endRun } from './runs'
import { setRunning } from './scheduler'
import { live } from './state'

/*
 * What the Companion streams about runs on this machine (03 §2.6), kept in the live state for
 * the windows to show until the transcript has it.
 */

const notificationSchema = v.object({ threadId: threadIdSchema, runId: v.optional(v.string()) })

/** Notifications the Companion keeps in its event log, numbered (`seq`). */
const NUMBERED = [
  'thread.state',
  'run.started',
  'run.ended',
  'message.completed',
  'tool.called',
  'tool.result',
  'permission.request',
  'permission.resolved',
  'awaiting.changed',
  'context.usage'
]
const numberedSchema = v.object({ documentId: v.string(), seq: v.number() })

/** Remembers the last numbered event of each document, to subscribe again after it. */
function followCursors(client: CompanionClient) {
  for (const method of NUMBERED)
    client.on(method, (params) => {
      const numbered = v.safeParse(numberedSchema, params)
      if (!numbered.success) return
      const { documentId, seq } = numbered.output
      if (seq > (live.cursors.get(documentId) ?? 0)) live.cursors.set(documentId, seq)
    })
}

const runStartedSchema = v.object({
  trigger: v.optional(runTriggerSchema, 'user'),
  startedBy: v.optional(v.string(), '')
})
const runEndedSchema = v.object({
  durationMs: v.number(),
  result: v.picklist(['success', 'error', 'interrupted', 'maxTurns'])
})

/**
 * Listens to what the Companion streams; `room` is the open document's threads, where a run that
 * ended here leaves its record (04 §1.4).
 */
export function listen(
  client: CompanionClient,
  refresh: () => void,
  room: () => ThreadsRoom | null
) {
  followCursors(client)
  const runOf = (params: unknown) => {
    const parsed = v.safeParse(notificationSchema, params)
    return parsed.success ? { ...parsed.output, run: live.runs.get(parsed.output.threadId) } : null
  }
  client.on('run.started', (params) => {
    const at = runOf(params)
    if (!at?.runId) return
    const started = v.parse(runStartedSchema, params)
    beginRun(room(), at.threadId, { runId: at.runId, ...started })
    live.runs.set(at.threadId, { runId: at.runId, text: '', tools: [], startedAt: Date.now() })
    setRunning(live.runs.size)
    refresh()
  })
  client.on('message.delta', (params) => {
    const at = runOf(params)
    const delta = v.safeParse(v.object({ kind: v.string(), text: v.string() }), params)
    if (!at?.run || !delta.success || delta.output.kind !== 'text') return
    at.run.text += delta.output.text
    refresh()
  })
  client.on('tool.called', (params) => {
    const at = runOf(params)
    const call = v.safeParse(
      v.object({ callId: v.string(), name: v.string(), input: v.unknown() }),
      params
    )
    if (!at?.run || !call.success) return
    // A paragraph break between the text before a tool call and the text after it.
    if (at.run.text && !at.run.text.endsWith('\n\n')) at.run.text += '\n\n'
    at.run.tools.push({
      callId: call.output.callId,
      name: toolName(call.output.name),
      detail: toolDetail(call.output.input),
      status: 'running',
      input: JSON.stringify(call.output.input, null, 2)
    })
    refresh()
  })
  client.on('tool.result', (params) => {
    const at = runOf(params)
    const result = v.safeParse(
      v.object({ callId: v.string(), ok: v.boolean(), summary: v.string() }),
      params
    )
    const call = result.success
      ? at?.run?.tools.find((tool) => tool.callId === result.output.callId)
      : undefined
    if (!call || !result.success) return
    call.status = result.output.ok ? 'ok' : 'error'
    call.output = result.output.summary
    refresh()
  })
  client.on('run.ended', (params) => {
    const at = runOf(params)
    const ended = v.safeParse(runEndedSchema, params)
    if (!at?.runId) return
    const threads = room()
    if (ended.success) {
      live.durations.set(at.runId, ended.output.durationMs)
      if (threads) {
        const keptBy = useCollabIdentity().name.value
        const { runId, threadId } = at
        void endRun(threads, threadId, { runId, result: ended.output.result, keptBy })
          .then(refresh)
          .catch((error: unknown) => console.warn('[threads] run record', error))
      }
    }
    live.runs.delete(at.threadId)
    live.permissions.delete(at.threadId)
    setRunning(live.runs.size)
    refresh()
  })
  client.on('permission.request', (params) => {
    const request = v.safeParse(permissionRequestSchema, params)
    if (!request.success) return
    const { threadId, requestId, toolName, input, deadline } = request.output
    const open = live.permissions.get(threadId) ?? []
    if (open.some((entry) => entry.requestId === requestId)) return
    open.push({ requestId, toolName, input, deadline: Date.parse(deadline) })
    live.permissions.set(threadId, open)
    refresh()
  })
  client.on('permission.resolved', (params) => {
    const resolved = v.safeParse(
      v.object({ threadId: threadIdSchema, requestId: v.string() }),
      params
    )
    if (!resolved.success) return
    const { threadId, requestId } = resolved.output
    const open = (live.permissions.get(threadId) ?? []).filter(
      (entry) => entry.requestId !== requestId
    )
    if (open.length > 0) live.permissions.set(threadId, open)
    else live.permissions.delete(threadId)
    refresh()
  })
}

const permissionRequestSchema = v.object({
  threadId: threadIdSchema,
  requestId: v.string(),
  toolName: v.string(),
  input: v.record(v.string(), v.unknown()),
  deadline: v.string()
})
