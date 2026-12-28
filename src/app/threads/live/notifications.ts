import * as v from 'valibot'

import { runTriggerSchema, threadIdSchema } from '@open-pencil/threads/protocol'

import { useCollabIdentity } from '@/app/collab/identity'
import { toast } from '@/app/shell/ui'
import type { CompanionClient } from '@/app/threads/companion/client'

import { toolDetail, toolName } from './display'
import { reportThreadDraft } from './drafting'
import { noticeRunEnded, roomAccountName } from './notices'
import { PEER_ID } from './peer'
import { restThreadAgentNow } from './resting'
import { openedThreadsRoom, type ThreadsRoom } from './room'
import { beginRun, endRun } from './runs'
import { setRunning } from './scheduler'
import { forgetSent, sentMessages } from './sent'
import { live, type LiveRun } from './state'
import {
  publishThreadStream,
  type OutgoingThreadStreamEvent,
  type ThreadStreamEvent
} from './stream'

/*
 * What the Companion streams about runs on this machine (03 §2.6), kept in the live state for
 * the windows to show until the transcript has it.
 */

const notificationSchema = v.object({
  documentId: v.string(),
  threadId: threadIdSchema,
  runId: v.optional(v.string())
})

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
  startedBy: v.optional(v.string(), ''),
  peer: v.optional(v.string())
})
const lockLostSchema = v.object({
  documentId: v.string(),
  threadId: threadIdSchema,
  by: v.nullable(v.object({ peer: v.string(), user: v.string() }))
})
const runEndedSchema = v.object({
  durationMs: v.number(),
  result: v.picklist(['success', 'error', 'interrupted', 'maxTurns'])
})

/** The threads whose runs go on this machine, which count against its parallel limit. */
const localRuns = new Set<string>()

/**
 * The runs this page streams to the other machines: those it asked for, which the lock names it
 * the runner of. Another tab of the same machine hears them too, and leaves them to this one.
 */
const streamedRuns = new Set<string>()

function publish(documentId: string, event: OutgoingThreadStreamEvent) {
  if (streamedRuns.has(event.runId)) publishThreadStream(documentId, event)
}

/** The threads running on this machine now, as its presence in a threads room says (03 §4.2). */
export function runsHere(): string[] {
  return [...localRuns]
}

/** A run that started, here or on another machine (`peer`), shown until its transcript lands. */
function showRun(threadId: string, runId: string, peer?: string) {
  const run: LiveRun = { runId, text: '', tools: [], startedAt: Date.now() }
  if (peer) run.peer = peer
  live.runs.set(threadId, run)
  setRunning(localRuns.size)
}

function showToolCalled(run: LiveRun, tool: Omit<LiveRun['tools'][number], 'status'>) {
  // A paragraph break between the text before a tool call and the text after it.
  if (run.text && !run.text.endsWith('\n\n')) run.text += '\n\n'
  run.tools.push({ ...tool, status: 'running' })
}

function showRunEnded(threadId: string, runId: string, durationMs: number | undefined) {
  if (durationMs !== undefined) live.durations.set(runId, durationMs)
  if (live.runs.get(threadId)?.runId === runId) live.runs.delete(threadId)
  setRunning(localRuns.size)
}

/**
 * Shows what another machine streams of its run (03 §4.3): only from the peer the thread's record
 * names as its runner, and never this page's own, which its Companion already told it.
 */
export function hearThreadStream(
  event: ThreadStreamEvent,
  refresh: () => void,
  room: () => ThreadsRoom | null
): void {
  if (event.peer === PEER_ID) return
  if (room()?.thread(event.threadId)?.runner?.peer !== event.peer) return
  // The start may arrive after its first words, or not at all for a room joined midway.
  if (event.type !== 'end' && live.runs.get(event.threadId)?.runId !== event.runId) {
    showRun(event.threadId, event.runId, event.peer)
  }
  const run = live.runs.get(event.threadId)
  if (event.type === 'delta' && run) run.text += event.text
  if (event.type === 'tool' && run) {
    const known = run.tools.find((tool) => tool.callId === event.callId)
    if (!known)
      showToolCalled(run, { callId: event.callId, name: event.name, detail: event.detail })
    const call = known ?? run.tools.find((tool) => tool.callId === event.callId)
    if (call && event.status !== 'running') {
      call.status = event.status
      call.output = event.summary
    }
  }
  if (event.type === 'end') showRunEnded(event.threadId, event.runId, event.durationMs)
  refresh()
}

/**
 * Listens to what the Companion streams; a run leaves its record in its own document's threads
 * (04 §1.4), which this page has open whether its tab is in front or behind another (fork).
 */
export function listen(client: CompanionClient, refresh: () => void) {
  const room = (documentId: string): ThreadsRoom | null => openedThreadsRoom(documentId) ?? null
  followCursors(client)
  const runOf = (params: unknown) => {
    const parsed = v.safeParse(notificationSchema, params)
    return parsed.success ? { ...parsed.output, run: live.runs.get(parsed.output.threadId) } : null
  }
  client.on('run.started', (params) => {
    const at = runOf(params)
    if (!at?.runId) return
    const started = v.parse(runStartedSchema, params)
    beginRun(room(at.documentId), at.threadId, {
      runId: at.runId,
      trigger: started.trigger,
      startedBy: started.startedBy
    })
    if ((started.peer ?? PEER_ID) === PEER_ID) streamedRuns.add(at.runId)
    localRuns.add(at.threadId)
    live.starting.delete(at.threadId)
    showRun(at.threadId, at.runId)
    publish(at.documentId, { type: 'run', threadId: at.threadId, runId: at.runId })
    refresh()
  })
  client.on('message.delta', (params) => {
    const at = runOf(params)
    const delta = v.safeParse(v.object({ kind: v.string(), text: v.string() }), params)
    if (!at?.run || !delta.success || delta.output.kind !== 'text') return
    at.run.text += delta.output.text
    publish(at.documentId, {
      type: 'delta',
      threadId: at.threadId,
      runId: at.run.runId,
      text: delta.output.text
    })
    refresh()
  })
  client.on('tool.input', (params) => {
    const at = runOf(params)
    const piece = v.safeParse(
      v.object({ callId: v.string(), name: v.string(), text: v.string() }),
      params
    )
    // The page that asked for the run is the one its calls come to.
    if (!at?.runId || !piece.success || !streamedRuns.has(at.runId)) return
    const { documentId, threadId } = at
    const { callId, name, text } = piece.output
    if (toolName(name) === 'render')
      reportThreadDraft({ type: 'delta', documentId, threadId, callId, text })
  })
  client.on('tool.called', (params) => {
    const at = runOf(params)
    const call = v.safeParse(
      v.object({ callId: v.string(), name: v.string(), input: v.unknown() }),
      params
    )
    if (!at?.run || !call.success) return
    const tool = {
      callId: call.output.callId,
      name: toolName(call.output.name),
      detail: toolDetail(call.output.input)
    }
    showToolCalled(at.run, { ...tool, input: JSON.stringify(call.output.input, null, 2) })
    publish(at.documentId, {
      type: 'tool',
      threadId: at.threadId,
      runId: at.run.runId,
      ...tool,
      status: 'running'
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
    if (result.success) reportThreadDraft({ type: 'end', callId: result.output.callId })
    if (!call || !result.success || !at?.run) return
    call.status = result.output.ok ? 'ok' : 'error'
    call.output = result.output.summary
    publish(at.documentId, {
      type: 'tool',
      threadId: at.threadId,
      runId: at.run.runId,
      callId: call.callId,
      name: call.name,
      detail: call.detail,
      status: call.status,
      summary: result.output.summary.slice(0, 2_000)
    })
    refresh()
  })
  client.on('run.ended', (params) => {
    const at = runOf(params)
    const ended = v.safeParse(runEndedSchema, params)
    if (!at?.runId) return
    reportThreadDraft({ type: 'rest', threadId: at.threadId })
    restThreadAgentNow(at.threadId)
    forgetSent(at.threadId, at.runId)
    const threads = room(at.documentId)
    if (ended.success) {
      if (threads) {
        const keptBy = roomAccountName(at.documentId) ?? useCollabIdentity().name.value
        const { runId, threadId } = at
        void endRun(threads, threadId, { runId, result: ended.output.result, keptBy })
          .then(refresh)
          .catch((error: unknown) => console.warn('[threads] run record', error))
      }
      publish(at.documentId, {
        type: 'end',
        threadId: at.threadId,
        runId: at.runId,
        durationMs: ended.output.durationMs
      })
    }
    // A run this page asked for tells who it concerns that it ended (03 §5.3).
    if (streamedRuns.has(at.runId) && threads && ended.success && ended.output.result === 'success')
      void noticeRunEnded(threads, at.threadId, at.runId)
    streamedRuns.delete(at.runId)
    localRuns.delete(at.threadId)
    showRunEnded(at.threadId, at.runId, ended.success ? ended.output.durationMs : undefined)
    live.permissions.delete(at.threadId)
    refresh()
  })
  // This machine's run stopped (03 §2.7): someone took the thread over, or no tab was open.
  client.on('thread.lockLost', (params) => {
    const lost = v.safeParse(lockLostSchema, params)
    if (!lost.success) return
    sentMessages.delete(lost.output.threadId)
    live.starting.delete(lost.output.threadId)
    const threads = room(lost.output.documentId)
    if (!threads) return
    const title = threads.thread(lost.output.threadId)?.title ?? 'スレッド'
    const by = lost.output.by
    toast.info(
      by
        ? `「${title}」は ${by.user} のマシンが引き継いだので、このマシンでは止めました`
        : `「${title}」は、開いている画面が無くなったので止めました`
    )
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
