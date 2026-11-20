import * as v from 'valibot'
import { reactive, watch } from 'vue'

import { parseColor } from '@open-pencil/scene-graph/color'
import type { Color } from '@open-pencil/scene-graph/primitives'
import { randomHex } from '@open-pencil/std/random'
import {
  threadIdSchema,
  type ThreadRecord,
  type TranscriptLine
} from '@open-pencil/threads/protocol'

import { useCollabIdentity } from '@/app/collab/identity'
import { useActiveEditorStoreRef, type EditorStore } from '@/app/editor/active-store'
import type { CompanionClient } from '@/app/threads/companion/client'
import { startCompanion } from '@/app/threads/companion/runtime'
import {
  AGENTS,
  MOCK_THREADS,
  type MockLayerRef,
  type MockLine,
  type MockThread,
  type MockToolCall
} from '@/app/threads/mock/store'

import { displayLines, toolDetail, toolName } from './display'
import { importThreadsFromDocument, mirrorThreadsIntoDocument } from './file'
import { ensureThreadsDocumentId, threadsDocumentId } from './identity'
import { openThreadsRoom, type ThreadsRoom } from './room'
import { unsentThreads } from './unsent'

/** This page's peer, as the lock and the Companion name it; new each time the app opens. */
const PEER_ID = randomHex(8)

/** A run in progress, as its notifications stream it, until its lines are in the transcript. */
interface LiveRun {
  runId: string
  text: string
  tools: (MockToolCall & { callId: string })[]
  startedAt: number
}

const live = reactive({
  documentId: null as string | null,
  runs: new Map<string, LiveRun>(),
  /** How long each finished run took, shown under its reply (05 §6). */
  durations: new Map<string, number>(),
  /**
   * Messages sent and not yet in the transcript: the CLI writes a message only once it starts,
   * seconds later, and until then it shows from here, so sending never looks lost.
   */
  sending: new Map<string, MockLine>()
})

let room: ThreadsRoom | null = null
let stopObserving: (() => void) | null = null
let started = false

/** Replaces a reactive list's items in place, one at a time (a spread call has a size limit). */
function replaceItems<T>(list: T[], items: readonly T[]) {
  list.length = 0
  for (const item of items) list.push(item)
}

const STATE_DETAIL: Record<ThreadRecord['state'], string> = {
  pending: '待機',
  active: '実行中',
  awaitingInput: '入力待ち',
  complete: '完了',
  error: 'エラー',
  readOnly: '読み取り専用',
  closed: '閉じた'
}

function seconds(ms: number): string {
  return `${Math.max(1, Math.round(ms / 1000))}s`
}

/** One thread as the window shows it: its record, its transcript, and the run streaming now. */
function project(
  record: ThreadRecord,
  lines: TranscriptLine[],
  target: MockThread | undefined
): MockThread {
  const agent = AGENTS[record.agentName] ?? { name: record.agentName, color: '#64748b' }
  const run = live.runs.get(record.id)
  const graph = useActiveEditorStoreRef().value?.graph
  const layerName = (id: string) => graph?.getNode(id)?.name
  const shown = displayLines(lines, agent.name, layerName).filter(
    (line) => !run || line.runId !== run.runId
  )
  for (const line of shown) {
    const duration = line.runId ? live.durations.get(line.runId) : undefined
    if (duration !== undefined) line.elapsed = seconds(duration)
  }
  const sending = live.sending.get(record.id)
  if (sending) {
    // Shown until the transcript has it: the last message from the same person with the same words.
    const arrived = shown.findLast((line) => line.role === 'user' && line.author === sending.author)
    if (arrived?.text === sending.text) live.sending.delete(record.id)
    else shown.push(sending)
  }
  if (run) {
    shown.push({
      role: 'assistant',
      author: agent.name,
      text: run.text,
      tools: run.tools,
      streaming: true,
      runId: run.runId
    })
  }
  const thread: MockThread = target ?? {
    id: record.id,
    agent,
    title: record.title,
    state: record.state,
    stateDetail: '',
    anchor: null,
    hop: 0,
    lines: [],
    usage: { tokens: '0', cost: '$0.00' },
    updatedAtLabel: '今'
  }
  thread.agent = agent
  thread.title = record.title
  thread.state = record.state
  thread.stateDetail = record.stateReason ?? record.summary ?? STATE_DETAIL[record.state]
  thread.anchorNodeId = record.anchors[0]
  thread.lines = shown
  thread.runner = record.runner
    ? { user: record.runner.user, mine: record.runner.peer === PEER_ID }
    : undefined
  thread.archived = record.archived
  return thread
}

/** Brings the thread list in line with the open document's threads, keeping each object. */
function refresh() {
  if (!room) return
  for (const agent of room.agents()) AGENTS[agent.name] = { name: agent.name, color: agent.color }
  const records = room.threads().toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
  const byId = new Map(MOCK_THREADS.map((thread) => [thread.id, thread]))
  const next = records.map((record) =>
    project(record, room?.lines(record.id) ?? [], byId.get(record.id))
  )
  // A thread being sent for the first time is in both until its record lands: keep one.
  const recorded = new Set(records.map((record) => record.id))
  const unsent = MOCK_THREADS.filter(
    (thread) => unsentThreads.has(thread.id) && !recorded.has(thread.id)
  )
  replaceItems(MOCK_THREADS, [unsent, next].flat())
}

function openRoom(documentId: string | null) {
  stopObserving?.()
  stopObserving = null
  room = null
  live.documentId = documentId
  if (!documentId) {
    replaceItems(
      MOCK_THREADS,
      MOCK_THREADS.filter((thread) => unsentThreads.has(thread.id))
    )
    return
  }
  const opened = openThreadsRoom(documentId)
  room = opened
  const stopRefreshing = opened.observe(refresh)
  let stopMirroring: (() => void) | null = null
  stopObserving = () => {
    stopRefreshing()
    stopMirroring?.()
  }
  void (async () => {
    await opened.ready
    // The file's own copy of its threads, then a copy kept in it for the next save (1-11).
    const store = useActiveEditorStoreRef().value
    if (store && threadsDocumentId(store) === documentId) {
      importThreadsFromDocument(store.graph, opened)
      stopMirroring = mirrorThreadsIntoDocument(store.graph, opened)
    }
    refresh()
  })()
}

const notificationSchema = v.object({ threadId: threadIdSchema, runId: v.optional(v.string()) })

function listen(client: CompanionClient) {
  const runOf = (params: unknown) => {
    const parsed = v.safeParse(notificationSchema, params)
    return parsed.success ? { ...parsed.output, run: live.runs.get(parsed.output.threadId) } : null
  }
  client.on('run.started', (params) => {
    const at = runOf(params)
    if (!at?.runId) return
    live.runs.set(at.threadId, { runId: at.runId, text: '', tools: [], startedAt: Date.now() })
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
    const ended = v.safeParse(v.object({ durationMs: v.number() }), params)
    if (!at?.runId) return
    if (ended.success) live.durations.set(at.runId, ended.output.durationMs)
    live.runs.delete(at.threadId)
    refresh()
  })
}

async function companion(): Promise<CompanionClient | null> {
  const identity = useCollabIdentity()
  const client = await startCompanion({ peerId: PEER_ID, userName: identity.name.value })
  if (client && !started) {
    started = true
    listen(client)
  }
  return client
}

/**
 * Keeps the thread list on screen in step with the open document's threads (07 §4, phase 1).
 * Safe to call from every component that shows threads: only the first call starts it.
 */
export function useLiveThreads() {
  const storeRef = useActiveEditorStoreRef()
  if (live.documentId === null && !stopObserving) {
    watch(
      () => (storeRef.value ? threadsDocumentId(storeRef.value) : null),
      (documentId) => {
        if (documentId !== live.documentId) openRoom(documentId)
      },
      { immediate: true }
    )
    void (async () => {
      const client = await companion()
      if (client && live.documentId)
        await client.request('threads.subscribe', { documentId: live.documentId })
    })()
  }
}

/**
 * Sends a person's message (05 §5.6): a thread not sent yet is created in the document's threads
 * and its first run starts; a thread that exists gets its next turn.
 */
export async function sendLive(
  store: EditorStore,
  thread: MockThread,
  author: string,
  text: string,
  layers: MockLayerRef[]
) {
  live.sending.set(thread.id, { role: 'user', author, text, layers })
  const documentId = ensureThreadsDocumentId(store)
  if (live.documentId !== documentId) openRoom(documentId)
  const opened = openThreadsRoom(documentId)
  await opened.ready
  const client = await companion()
  if (!client) throw new Error('Companion に接続できません')
  await client.request('threads.subscribe', { documentId })
  const message = { text, layers: layers.map((layer) => layer.id) }
  if (opened.thread(thread.id)) {
    await client.request('threads.send', { documentId, id: thread.id, author, message })
    return
  }
  const agent =
    opened.agents().find((candidate) => candidate.name === thread.agent.name) ??
    opened.agents().at(0)
  if (!agent) throw new Error('エージェントがありません')
  await client.request('threads.create', {
    documentId,
    id: v.parse(threadIdSchema, thread.id),
    agent: agent.id,
    anchors: thread.anchorNodeId ? [thread.anchorNodeId] : [],
    origin: { kind: 'user', by: author },
    title: thread.title,
    author,
    firstMessage: message
  })
  // Only now is it kept in the document's threads; until then it showed from here.
  unsentThreads.delete(thread.id)
}

/** A message that failed to send stops showing as sent. */
export function forgetSending(threadId: string) {
  live.sending.delete(threadId)
}

/** Stops the thread's run (05 §5.6, the stop button). */
export async function interruptLive(thread: MockThread) {
  const client = await companion()
  if (client && live.documentId)
    await client.request('threads.interrupt', { documentId: live.documentId, id: thread.id })
}

/**
 * The agent a thread's MCP session belongs to, by the chat ID the Companion gives it (the
 * thread's hex), so it shows at work under its own name and color rather than a callsign.
 */
export function threadAgentIdentity(chat: string): { name: string; color: Color } | null {
  const thread = MOCK_THREADS.find((candidate) => candidate.id === `t_${chat}`)
  if (!thread) return null
  return { name: thread.agent.name, color: parseColor(thread.agent.color) }
}
