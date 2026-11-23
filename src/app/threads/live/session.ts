import * as v from 'valibot'
import { watch } from 'vue'

import { parseColor } from '@open-pencil/scene-graph/color'
import type { Color } from '@open-pencil/scene-graph/primitives'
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
import { companionClient, companionRuntime, startCompanion } from '@/app/threads/companion/runtime'
import {
  AGENTS,
  MOCK_THREADS,
  type MockAttachment,
  type MockCommentRef,
  type MockLayerRef,
  type MockLine,
  type MockThread
} from '@/app/threads/mock/store'

import { joinThreadsRoom, threadsAllowedIn } from './access'
import { keepConfig, showAgents } from './agents'
import { blobURL } from './blobs'
import { displayLines, toolName } from './display'
import { importThreadsFromDocument, mirrorThreadsIntoDocument } from './file'
import { ensureThreadsDocumentId, threadsDocumentId } from './identity'
import { ageLabel, costLabel, permissionCode, seconds, stateDetail } from './labels'
import { runnerHealth, runnerOf, watchPeers } from './liveness'
import { keepLocally, keepPrefsLocally } from './local'
import { liveModels, loadModels, loadSkills, modelLabel } from './models'
import { hearThreadStream, listen } from './notifications'
import { commentRef, storeAttachments } from './outgoing'
import { PEER_ID } from './peer'
import { sharePresence } from './presence'
import { openThreadsRoom, type ThreadsRoom } from './room'
import { followScheduler, setRunning } from './scheduler'
import { live } from './state'
import { useThreadStream } from './stream'
import { unsentThreads } from './unsent'

let room: ThreadsRoom | null = null
let stopObserving: (() => void) | null = null

/** Replaces a reactive list's items in place, one at a time (a spread call has a size limit). */
function replaceItems<T>(list: T[], items: readonly T[]) {
  list.length = 0
  for (const item of items) list.push(item)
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

/**
 * Where a thread came from: another thread's agent started it, beside that thread, or under it
 * when that agent orchestrates (04 §1.2); and the hop of the last message passed to it.
 */
function relations(record: ThreadRecord, lines: TranscriptLine[]): Partial<MockThread> {
  const origin = record.origin.kind === 'thread' ? record.origin.thread : undefined
  const starter = origin ? room?.thread(origin) : null
  // Started from a comment: the comment as it reads now, for its card and the window.
  const comment = record.origin.kind === 'comment' ? commentRef(record.origin.thread) : undefined
  return {
    originComment: comment,
    startedBy: origin,
    parent: starter && room?.agent(starter.agent)?.orchestrates ? origin : undefined,
    hop: lines.findLast((line) => line.via)?.via?.hop ?? 0
  }
}

/** One thread as the window shows it: its record, its transcript, and the run streaming now. */
function project(
  record: ThreadRecord,
  lines: TranscriptLine[],
  target: MockThread | undefined
): MockThread {
  // By its ID, so a renamed agent shows its new name; a deleted one, the name it had.
  const current = room?.agent(record.agent)
  const agent = current
    ? { name: current.name, color: current.color }
    : (AGENTS[record.agentName] ?? { name: record.agentName, color: '#64748b' })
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
  // Another machine's permission box is answered there only (01 FR-H09): here, whose it is.
  const elsewhere = record.runner && record.runner.peer !== PEER_ID ? record.runner.user : null
  thread.stateDetail =
    elsewhere && record.state === 'awaitingInput' ? `${elsewhere} の許可待ち` : stateDetail(record)
  thread.updatedAtLabel = ageLabel(Date.now() - Date.parse(record.updatedAt))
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
  thread.runner = runnerOf(record)
  thread.archived = record.archived
  Object.assign(thread, relations(record, lines))
  return thread
}

/**
 * Drops what another machine streamed of a run it no longer runs (03 §4.3): its lock moved, or
 * it went quiet, so the rest of that reply will not come; the transcript has what was written.
 */
function dropStaleStreams(): boolean {
  let dropped = false
  for (const [threadId, run] of live.runs) {
    if (!run.peer) continue
    const runner = room?.thread(threadId)?.runner
    if (runner?.peer === run.peer && !runnerHealth(run.peer)) continue
    live.runs.delete(threadId)
    dropped = true
  }
  return dropped
}

/** Looks again at whether the runners of threads on other machines still answer. */
function refreshRunners() {
  if (!room) return
  if (dropStaleStreams()) {
    refresh()
    return
  }
  for (const thread of MOCK_THREADS) {
    const record = room.thread(thread.id)
    if (record?.runner && thread.runner?.health !== runnerHealth(record.runner.peer))
      thread.runner = runnerOf(record)
  }
}

/** Brings the thread list in line with the open document's threads, keeping each object. */
function refresh() {
  if (!room) return
  dropStaleStreams()
  showAgents(room)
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
  let stopKeeping: (() => void) | null = null
  let stopConfig: (() => void) | null = null
  let stopSharing: (() => void) | null = null
  stopObserving = () => {
    stopRefreshing()
    stopMirroring?.()
    stopKeeping?.()
    stopConfig?.()
    stopSharing?.()
  }
  void (async () => {
    await opened.ready
    // The file's own copy of its threads, then a copy kept in it for the next save (1-11).
    const store = useActiveEditorStoreRef().value
    if (store && threadsDocumentId(store) === documentId) {
      importThreadsFromDocument(store.graph, opened)
      stopMirroring = mirrorThreadsIntoDocument(store, opened)
    }
    refresh()
    // What this device kept of the document's threads: unsent ones, drafts, windows, the dock.
    if (live.documentId === documentId) {
      stopKeeping = keepLocally(documentId)
      stopConfig = keepConfig(opened)
    }
    // A Cloud document's threads sync with everyone who may read them (07 §10 7-7).
    if (store && live.documentId === documentId) {
      const link = await joinThreadsRoom(store, opened.doc, opened.awareness).catch(
        (error: unknown) => {
          console.warn('[threads] could not join the threads room:', error)
          return null
        }
      )
      if (link && live.documentId !== documentId) link.leave()
      else if (link) {
        // Runs other machines write stream in here, as this machine's go out (03 §4.3).
        useThreadStream(link.stream, (event) => hearThreadStream(event, refresh, () => room))
        // The others tell from this machine's beat whether its runs still answer (03 §4.2).
        const stopPresence = sharePresence(opened.awareness)
        const stopWatching = watchPeers(opened.awareness, refreshRunners)
        stopSharing = () => {
          stopPresence()
          stopWatching()
          useThreadStream(null, () => undefined)
          link.leave()
        }
      }
    }
  })()
}

export async function companion(): Promise<CompanionClient | null> {
  const identity = useCollabIdentity()
  const client = await startCompanion({ peerId: PEER_ID, userName: identity.name.value })
  if (client) wire(client)
  return client
}

/** The connection the session listens on; a new one after a reconnect is listened on afresh. */
let wired: CompanionClient | null = null

/**
 * Listens on a connection and asks it what the composer and the dialog offer. After a reconnect
 * the Companion has forgotten this tab: the open document is subscribed again, and runs it
 * reported before are no longer known to be going.
 */
function wire(client: CompanionClient) {
  if (wired === client) return
  const again = wired !== null
  wired = client
  listen(client, refresh, () => room)
  followScheduler(client)
  void loadModels(client)
  void loadSkills(client)
  if (!again) return
  live.runs.clear()
  live.permissions.clear()
  setRunning(0)
  refresh()
  // What came while it was away: the Companion sends the events after the last one seen.
  if (live.documentId) void subscribe(client, live.documentId)
}

const subscribedSchema = v.object({ cursor: v.optional(v.number()) })

/**
 * Asks the Companion for a document's notifications (03 §2.4 `threads.subscribe`), from the last
 * event this tab saw if it saw any, and notes where it starts otherwise.
 */
async function subscribe(client: CompanionClient, documentId: string) {
  const since = live.cursors.get(documentId)
  try {
    const answer = v.safeParse(
      subscribedSchema,
      await client.request(
        'threads.subscribe',
        since === undefined ? { documentId } : { documentId, since }
      )
    )
    const cursor = answer.success ? answer.output.cursor : undefined
    if (cursor !== undefined && since === undefined) live.cursors.set(documentId, cursor)
  } catch (error) {
    console.warn('[threads] subscribe', error)
  }
}

/**
 * Keeps the thread list on screen in step with the open document's threads (07 §4, phase 1).
 * Safe to call from every component that shows threads: only the first call starts it.
 */
export function useLiveThreads() {
  const storeRef = useActiveEditorStoreRef()
  keepPrefsLocally()
  if (live.documentId === null && !stopObserving) {
    watch(
      () => (threadsAllowedIn(storeRef.value) ? threadsDocumentId(storeRef.value) : null),
      (documentId) => {
        if (documentId !== live.documentId) openRoom(documentId)
      },
      { immediate: true }
    )
    void (async () => {
      const client = await companion()
      if (client && live.documentId) await subscribe(client, live.documentId)
    })()
    // A connection made by a reconnect, when nothing here asked for it.
    watch(
      () => companionRuntime.connections,
      () => {
        const client = companionClient()
        if (client) wire(client)
      }
    )
  }
}

/**
 * The Companion, told this tab has the document open (`threads.subscribe`), so what it writes
 * for the document's threads comes here; null when it cannot be reached.
 */
export async function companionFor(documentId: string): Promise<CompanionClient | null> {
  const client = await companion()
  if (!client) return null
  if (!live.cursors.has(documentId)) await subscribe(client, documentId)
  else await client.request('threads.subscribe', { documentId })
  return client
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
  if (!threadsAllowedIn(store)) throw new Error('この文書ではスレッドを動かせません')
  live.sending.set(thread.id, { role: 'user', author, text, layers, ...attached })
  const documentId = ensureThreadsDocumentId(store)
  if (live.documentId !== documentId) openRoom(documentId)
  const opened = openThreadsRoom(documentId)
  await opened.ready
  const client = await companionFor(documentId)
  if (!client) throw new Error('Companion に接続できません')
  const message: OutgoingMessage = {
    text,
    layers: layers.map((layer) => layer.id),
    ...(await storeAttachments(attached.attachments))
  }
  if (attached.comments.length > 0)
    message.comments = attached.comments.map((comment) => comment.id)
  // What was chosen since the last message goes with this one, and is kept in the thread from then.
  const settings = live.choices.get(thread.id)
  const record = opened.thread(thread.id)
  if (record && !opened.agent(record.agent))
    throw new Error(`エージェント「${record.agentName}」は削除されています`)
  // Only someone who may edit the document sends (03 §2.8); the Companion checks it again.
  const permission = store.state.hostRestrictions.readOnly ? 'view' : 'edit'
  if (record) {
    await client.request('threads.send', {
      documentId,
      id: thread.id,
      author,
      message,
      settings,
      permission
    })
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
    settings,
    permission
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

export { liveModels, liveSkills, menuModels, modelLabel } from './models'

/**
 * Puts threads away or brings them back in the document's threads (04 §1.2 `archived`): the app
 * writes it itself, without the Companion. A thread running now is left as it is.
 */
export function setArchivedLive(ids: string[], archived: { by: string; at: string } | null) {
  if (!room) return
  for (const id of ids) {
    const record = room.thread(id)
    if (!record || record.state === 'active' || record.state === 'awaitingInput') continue
    const next: ThreadRecord = { ...record, updatedAt: new Date().toISOString() }
    if (archived) next.archived = archived
    else delete next.archived
    room.putThread(next)
  }
}

/** The open document's threads, for what edits them directly (the Agents dialog). */
export function liveRoom(): ThreadsRoom | null {
  return room
}

/**
 * The open document's threads, given an ID and opened first if it has none yet: editing its
 * agents is the first thing some documents do with threads.
 */
export async function ensureLiveRoom(): Promise<ThreadsRoom | null> {
  const store = useActiveEditorStoreRef().value
  if (!threadsAllowedIn(store)) return null
  const documentId = ensureThreadsDocumentId(store)
  if (live.documentId !== documentId) openRoom(documentId)
  const opened = openThreadsRoom(documentId)
  await opened.ready
  return opened
}

/**
 * The editor a thread's MCP session works in, by its chat (the thread's hex): the open document,
 * when the thread is one of its threads. Its calls go there without naming a document.
 */
export function threadChatStore(chat: string | undefined): EditorStore | undefined {
  if (!chat || !room?.thread(`t_${chat}`)) return undefined
  const store = useActiveEditorStoreRef().value
  return threadsAllowedIn(store) && threadsDocumentId(store) === room.documentId ? store : undefined
}

/** The document whose threads are open, if any. */
export function liveDocumentId(): string | null {
  return live.documentId
}

export { ageLabel } from './labels'
