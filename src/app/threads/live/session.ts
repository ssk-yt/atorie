import * as v from 'valibot'
import { reactive, watch } from 'vue'

import { parseColor } from '@open-pencil/scene-graph/color'
import type { Color } from '@open-pencil/scene-graph/primitives'
import { randomHex } from '@open-pencil/std/random'
import {
  permissionModeSchema,
  threadIdSchema,
  type OutgoingMessage,
  type PermissionMode,
  type RunSettings,
  type ThreadRecord,
  type TranscriptLine
} from '@open-pencil/threads/protocol'

import { useCollabIdentity } from '@/app/collab/identity'
import { useActiveEditorStoreRef, type EditorStore } from '@/app/editor/active-store'
import type { CompanionClient } from '@/app/threads/companion/client'
import { companionClient, startCompanion } from '@/app/threads/companion/runtime'
import {
  AGENTS,
  MOCK_THREADS,
  type MockAttachment,
  type MockCommentRef,
  type MockLayerRef,
  type MockLine,
  type MockThread,
  type MockToolCall
} from '@/app/threads/mock/store'

import { blobURL } from './blobs'
import { displayLines, toolDetail, toolName } from './display'
import { importThreadsFromDocument, mirrorThreadsIntoDocument } from './file'
import { ensureThreadsDocumentId, threadsDocumentId } from './identity'
import { liveModels, loadModels, modelLabel } from './models'
import { commentRef, storeAttachments } from './outgoing'
import { openThreadsRoom, type ThreadsRoom } from './room'
import { followScheduler, setLiveCeiling, setRunning, waitingDetail } from './scheduler'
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
  sending: new Map<string, MockLine>(),
  /** Permission boxes open on this machine, oldest first, by thread (05 §4.7). */
  permissions: new Map<string, LivePermission[]>(),
  /** Model, effort and mode chosen in a composer, sent with the thread's next message. */
  choices: new Map<string, RunSettings>()
})

/** A tool call waiting for the person: what it is, and when it is denied on its own. */
interface LivePermission {
  requestId: string
  toolName: string
  input: Record<string, unknown>
  deadline: number
}

/** The prefix the Companion gives a state reason while a run waits on a permission box. */
const PERMISSION_REASON = 'permission: '

/** What the box shows of a call: the code for `eval`, otherwise its input. */
function permissionCode(input: Record<string, unknown>): string {
  if (typeof input.code === 'string') return input.code
  return JSON.stringify(input, null, 2)
}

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

function stateDetail(record: ThreadRecord): string {
  const reason = record.stateReason
  if (reason?.startsWith(PERMISSION_REASON))
    return `${reason.slice(PERMISSION_REASON.length)} の許可を待っています`
  const waiting = reason ? waitingDetail(reason) : null
  return waiting ?? reason ?? record.summary ?? STATE_DETAIL[record.state]
}

/** How large a context the ring assumes before a run has said. */
const DEFAULT_CONTEXT_WINDOW = 200_000

/**
 * The model, effort and mode a thread's next message runs with (05 §5.5): what its composer chose,
 * else what the thread ran with, else its agent's.
 */
export function liveSession(thread: MockThread): {
  model: string
  effort: string
  mode: PermissionMode
} {
  const record = room?.thread(thread.id) ?? null
  const agents = room?.agents() ?? []
  const agent =
    agents.find((candidate) => candidate.id === record?.agent) ??
    agents.find((candidate) => candidate.name === thread.agent.name)
  const fallback: Required<RunSettings> = {
    model: agent?.model ?? 'opus',
    effort: agent?.effort ?? 'medium',
    mode: agent?.mode ?? 'auto'
  }
  return { ...fallback, ...record?.settings, ...live.choices.get(thread.id) }
}

function costLabel(usd: number): string {
  return `$${usd.toFixed(2)}`
}

function seconds(ms: number): string {
  return `${Math.max(1, Math.round(ms / 1000))}s`
}

/**
 * A thread's conversation as the window shows it: the transcript, a message being sent, and the
 * reply streaming now.
 */
function shownLines(record: ThreadRecord, lines: TranscriptLine[], agentName: string): MockLine[] {
  const run = live.runs.get(record.id)
  const graph = useActiveEditorStoreRef().value?.graph
  const layerName = (id: string) => graph?.getNode(id)?.name
  const context = { layerName, modelLabel, imageURL: blobURL, comment: commentRef }
  const shown = displayLines(lines, agentName, context).filter(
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
      author: agentName,
      text: run.text,
      tools: run.tools,
      streaming: true,
      runId: run.runId
    })
  }
  return shown
}

/** The permission box a thread shows: its oldest open request. */
function pendingPermissionOf(threadId: string): MockThread['pendingPermission'] {
  const permission = live.permissions.get(threadId)?.[0]
  if (!permission) return undefined
  return {
    tool: toolName(permission.toolName),
    code: permissionCode(permission.input),
    secondsLeft: Math.max(0, Math.ceil((permission.deadline - Date.now()) / 1000)),
    deadline: permission.deadline,
    requestId: permission.requestId
  }
}

/** One thread as the window shows it: its record, its transcript, and the run streaming now. */
function project(
  record: ThreadRecord,
  lines: TranscriptLine[],
  target: MockThread | undefined
): MockThread {
  const agent = AGENTS[record.agentName] ?? { name: record.agentName, color: '#64748b' }
  const shown = shownLines(record, lines, agent.name)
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
  thread.stateDetail = stateDetail(record)
  thread.waiting = record.state === 'pending' && !!record.stateReason?.startsWith('waiting:')
  thread.pendingPermission = pendingPermissionOf(record.id)
  const usage = record.usage ?? { inputTokens: 0, outputTokens: 0, costUsd: 0, runs: 0 }
  thread.session = {
    ...liveSession(thread),
    contextUsed: usage.contextUsed ?? 0,
    contextTotal: usage.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    sessionCost: costLabel(usage.costUsd)
  }
  thread.usage = {
    tokens: String(usage.inputTokens + usage.outputTokens),
    cost: costLabel(usage.costUsd)
  }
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
    const ended = v.safeParse(v.object({ durationMs: v.number() }), params)
    if (!at?.runId) return
    if (ended.success) live.durations.set(at.runId, ended.output.durationMs)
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

async function companion(): Promise<CompanionClient | null> {
  const identity = useCollabIdentity()
  const client = await startCompanion({ peerId: PEER_ID, userName: identity.name.value })
  if (client && !started) {
    started = true
    listen(client)
    followScheduler(client)
    void loadModels(client)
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
  layers: MockLayerRef[],
  attached: { attachments: MockAttachment[]; comments: MockCommentRef[] } = {
    attachments: [],
    comments: []
  }
) {
  live.sending.set(thread.id, { role: 'user', author, text, layers, ...attached })
  const documentId = ensureThreadsDocumentId(store)
  if (live.documentId !== documentId) openRoom(documentId)
  const opened = openThreadsRoom(documentId)
  await opened.ready
  const client = await companion()
  if (!client) throw new Error('Companion に接続できません')
  await client.request('threads.subscribe', { documentId })
  const message: OutgoingMessage = {
    text,
    layers: layers.map((layer) => layer.id),
    ...(await storeAttachments(attached.attachments))
  }
  if (attached.comments.length > 0)
    message.comments = attached.comments.map((comment) => comment.id)
  // What was chosen since the last message goes with this one, and is kept in the thread from then.
  const settings = live.choices.get(thread.id)
  if (opened.thread(thread.id)) {
    await client.request('threads.send', { documentId, id: thread.id, author, message, settings })
    live.choices.delete(thread.id)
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
    firstMessage: message,
    settings
  })
  live.choices.delete(thread.id)
  // Only now is it kept in the document's threads; until then it showed from here.
  unsentThreads.delete(thread.id)
}

/**
 * A model, effort or mode chosen in a thread's composer; it goes with the next message. A model
 * that does not take the chosen effort brings its own default with it.
 */
export function chooseLiveSetting(
  thread: MockThread,
  key: 'model' | 'effort' | 'mode',
  value: string
) {
  const chosen: RunSettings = { ...live.choices.get(thread.id) }
  if (key === 'mode') {
    const parsed = v.safeParse(permissionModeSchema, value)
    if (!parsed.success) return
    chosen.mode = parsed.output
  } else if (key === 'effort') {
    chosen.effort = value
  } else {
    chosen.model = value
    const model = liveModels().find((option) => option.id === value)
    const effort = liveSession(thread).effort
    if (model && !model.efforts.includes(effort) && model.defaultEffort)
      chosen.effort = model.defaultEffort
  }
  live.choices.set(thread.id, chosen)
  refresh()
}

/**
 * The person's answer to the permission box (05 §4.7): allow once, allow for the rest of the
 * thread on this machine, or deny. The box closes when the Companion says it is resolved.
 */
export async function respondLive(
  thread: MockThread,
  behavior: 'allow' | 'deny',
  remember: 'once' | 'thread' = 'once'
) {
  const requestId = thread.pendingPermission?.requestId
  const client = await companion()
  if (!client || !requestId) return
  await client.request('permission.respond', { requestId, behavior, remember })
}

/** A message that failed to send stops showing as sent. */
export function forgetSending(threadId: string) {
  live.sending.delete(threadId)
}

/** How many threads this machine runs at once (05 §11.1 全般). */
export async function setMaxParallel(maxParallel: number) {
  const client = await companion()
  if (client) await setLiveCeiling(client, maxParallel)
}

/** When a thread was last said to be typed in, so it is said once in a while, not per key. */
const typedAt = new Map<string, number>()
const TYPING_EVERY_MS = 10_000

/**
 * Someone types in a thread's composer: its CLI starts now, so sending finds it up (02 §2.2,
 * `threads.typing`). Only for a thread already in the document's threads.
 */
export function typingLive(thread: MockThread) {
  const documentId = live.documentId
  if (!documentId || !room?.thread(thread.id)) return
  const last = typedAt.get(thread.id) ?? 0
  if (Date.now() - last < TYPING_EVERY_MS) return
  typedAt.set(thread.id, Date.now())
  void (async () => {
    const client = await companion()
    await client?.request('threads.typing', { documentId, id: thread.id, typing: true })
  })().catch((error: unknown) => console.warn('[threads] typing', error))
}

/** Where each thread's window is, as `ui.focus` tells the Companion (03 §2.4). */
const places = new Map<string, { open: boolean; visible: boolean; focused: boolean }>()
const placeTimers = new Map<string, ReturnType<typeof setTimeout>>()
const PLACE_SETTLE_MS = 200

/**
 * A thread's window opened, closed, folded, or its composer took or lost the focus: the
 * Companion keeps the thread's CLI up for longer or shorter (02 §2.2, the grace period).
 */
export function placeWindow(
  threadId: string,
  place: Partial<{ open: boolean; visible: boolean; focused: boolean }>
) {
  const next = { open: false, visible: false, focused: false, ...places.get(threadId), ...place }
  places.set(threadId, next)
  clearTimeout(placeTimers.get(threadId))
  // A window that opens and focuses at once says so once.
  placeTimers.set(
    threadId,
    setTimeout(() => {
      placeTimers.delete(threadId)
      const client = companionClient()
      if (!client || !v.is(threadIdSchema, threadId)) return
      void client.request('ui.focus', { threadId, ...next }).catch(() => undefined)
    }, PLACE_SETTLE_MS)
  )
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

export { liveModels, menuModels, modelLabel } from './models'
