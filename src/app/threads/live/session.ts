import * as v from 'valibot'
import { effectScope, watch } from 'vue'

import {
  permissionModeSchema,
  runSettingsOf,
  threadIdSchema,
  type CLIName,
  type OutgoingMessage,
  type PermissionMode,
  type RunSettings,
  type ThreadRecord,
  type TranscriptLine
} from '@open-pencil/threads/protocol'

import { useCollabIdentity } from '@/app/collab/identity'
import { useActiveEditorStoreRef, type EditorStore } from '@/app/editor/active-store'
import { getTabsSnapshot } from '@/app/tabs/state'
import type { CompanionClient } from '@/app/threads/companion/client'
import { companionClient, companionRuntime, startCompanion } from '@/app/threads/companion/runtime'
import {
  AGENTS,
  MOCK_THREADS,
  type MockAttachment,
  type MockCommentRef,
  type MockLayerRef,
  type MockThread
} from '@/app/threads/mock/store'

import { isCloudDocument, threadsAllowedIn, threadsRunIn } from './access'
import { keepConfig, showAgents } from './agents'
import { whenBlobsChange } from './blobs'
import { toolName } from './display'
import { inFront, threadsDocumentStore } from './documents'
import { importThreadsFromDocument, mirrorThreadsIntoDocument } from './file'
import { claimThreads, homeOf } from './home'
import { ensureThreadsDocumentId, threadsDocumentId } from './identity'
import { keepRoom, keptRoom, leaveClosedRooms, leaveKeptRoom } from './kept-rooms'
import { ageLabel, costLabel, permissionCode, shownState, stateDetail } from './labels'
import { dropStaleStreams, runnerHealth, runnerOf } from './liveness'
import { keepLocally, keepPrefsLocally } from './local'
import { followModels, liveModel, liveModels, loadSkills } from './models'
import { noticeAccount, noticeSent } from './notices'
import { listen } from './notifications'
import { commentRef, storeAttachments } from './outgoing'
import { PEER_ID } from './peer'
import { forgetThreadsRoom, openThreadsRoom, type ThreadsRoom } from './room'
import { agentsSettled, settleAgents } from './roster'
import { followScheduler, setRunning } from './scheduler'
import { acceptedRun, takenBack } from './sent'
import { shareThreads } from './sharing'
import { shownLines } from './shown'
import { live } from './state'
import { awaitStep, forgetStep, whenInStep } from './step'
import { unsentThreads } from './unsent'
import { versionBeforeSending } from './versions'
import { shareWorkspaceAgents } from './workspace-agents'

let room: ThreadsRoom | null = null
let stopObserving: (() => void) | null = null

/** Replaces a reactive list's items in place, one at a time (a spread call has a size limit). */
function replaceItems<T>(list: T[], items: readonly T[]) {
  list.length = 0
  for (const item of items) list.push(item)
}

/** How large a context the ring assumes before a run has said. */
const DEFAULT_CONTEXT_WINDOW = 200_000

/** What an agent runs with before the document's agents are known. */
const NEW_AGENT = { runtime: 'claude', model: 'opus', effort: 'medium', mode: 'auto' } as const

/**
 * The CLI, model, effort and mode a thread's next message runs with (05 §5.5): what its composer chose,
 * else what the thread ran with, else its agent's.
 */
export function liveSession(thread: MockThread): {
  cli: CLIName
  model: string
  /** Empty for a model that has none to choose. */
  effort: string
  mode: PermissionMode
} {
  // Read first, so a view of this follows the thread's agent as it is chosen (`handover.ts`).
  const { name } = thread.agent
  const record = room?.thread(thread.id) ?? null
  const agents = room?.agents() ?? []
  const agent =
    agents.find((candidate) => candidate.id === record?.agent) ??
    agents.find((candidate) => candidate.name === name)
  const run = runSettingsOf(live.choices.get(thread.id), record, agent ?? NEW_AGENT)
  // With none chosen, its CLI's own default, which it lists first.
  const model = run.model ?? liveModels(run.cli).at(0)?.id ?? ''
  return { ...run, model, effort: run.effort ?? liveModel(run.cli, model)?.defaultEffort ?? '' }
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
  const shown = shownLines(record, lines, agent.name, room?.restores() ?? [])
  const thread: MockThread = target ?? {
    id: record.id,
    agent,
    title: record.title,
    state: shownState(record, room),
    stateDetail: '',
    anchor: null,
    hop: 0,
    lines: [],
    usage: { tokens: '0', cost: '$0.00' },
    updatedAtLabel: '今'
  }
  thread.agent = agent
  thread.title = record.title
  thread.state = shownState(record, room)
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
  Object.assign(thread, { anchorNodeId: record.anchors[0], pageId: record.page })
  thread.lines = shown
  thread.runner = runnerOf(record)
  thread.archived = record.archived
  Object.assign(thread, relations(record, lines))
  return thread
}

/** Looks again at whether the runners of threads on other machines still answer. */
function refreshRunners() {
  if (!room) return
  if (dropStaleStreams(room)) {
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
  dropStaleStreams(room)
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

/** Shows the open document's threads again, after what a tab hides of them changed. */
export function refreshLive() {
  refresh()
}

/** The open room, when this person only reads it: this device keeps none of it once left. */
let readOnlyRoom: string | null = null

/** What tells the Companion a document's threads are back in step, so it sends what waited. */
const toldBackInStep = (documentId: string) => () => {
  void companionFor(documentId).catch((error: unknown) =>
    console.warn('[threads] could not tell the Companion the threads are in step:', error)
  )
}

function openRoom(documentId: string | null) {
  stopObserving?.()
  stopObserving = null
  room = null
  if (readOnlyRoom && readOnlyRoom !== documentId) void forgetThreadsRoom(readOnlyRoom)
  const showing = useActiveEditorStoreRef().value
  readOnlyRoom = documentId && !threadsRunIn(showing) ? documentId : null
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
  // A Cloud document's copy is not in step with its room until the room joins (`shareThreads`),
  // unless this page stayed in it while the document was behind another tab.
  if (showing && isCloudDocument(showing) && !keptRoom(documentId)) awaitStep(documentId)
  const stopRefreshing = opened.observe(refresh)
  const stopBlobs = whenBlobsChange(refresh)
  let stopMirroring: (() => void) | null = null
  let stopKeeping: (() => void) | null = null
  let stopConfig: (() => void) | null = null
  let stopSharing: (() => void) | null = null
  stopObserving = () => {
    if (!keptRoom(documentId)) forgetStep(documentId)
    stopRefreshing()
    stopBlobs()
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
      // Threads another document owns: this one takes a copy under a new ID, which opens instead.
      if (await claimThreads(store, opened)) return
      importThreadsFromDocument(store.graph, opened)
      // A Cloud document's agents are its workspace's where its Cloud keeps them (issue #5);
      // else they settle once its room is in step (`shareThreads`), a file's at once.
      if (isCloudDocument(store) && (await shareWorkspaceAgents(store, opened)))
        settleAgents(opened)
      else if (threadsRunIn(store) && !isCloudDocument(store)) settleAgents(opened)
      stopMirroring = mirrorThreadsIntoDocument(store, opened)
    }
    refresh()
    // What this device kept of the document's threads: unsent ones, drafts, windows, the dock.
    if (live.documentId === documentId) {
      stopKeeping = keepLocally(documentId)
      stopConfig = keepConfig(opened)
    }
    const hooks = { refresh, lookAgain: refreshRunners, backInStep: toldBackInStep(documentId) }
    if (store && live.documentId === documentId && threadsRunIn(store)) {
      keepRoom(store, opened, hooks)
    } else if (store && live.documentId === documentId) {
      stopSharing = await shareThreads(store, opened, {
        ...hooks,
        stillOpen: () => live.documentId === documentId
      })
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
  listen(client, refresh)
  followScheduler(client)
  followModels(client)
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
 * Whether a tab of this page has `documentId` open, in front or behind another, and this person
 * directs its agents, not only reads.
 */
function directs(documentId: string): boolean {
  return threadsDocumentStore(documentId) !== undefined
}

/**
 * Asks the Companion for a document's notifications (03 §2.4 `threads.subscribe`), from the last
 * event this tab saw if it saw any, and notes where it starts otherwise.
 */
async function subscribe(client: CompanionClient, documentId: string) {
  if (!directs(documentId)) return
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

let following = false
/**
 * Keeps the thread list on screen in step with the open document's threads (07 §4, phase 1).
 * Safe to call from every component that shows threads: the first call starts it for good.
 */
export function useLiveThreads() {
  keepPrefsLocally()
  if (following) return
  following = true
  effectScope(true).run(() => {
    const storeRef = useActiveEditorStoreRef()
    // Again when the tab's document moves, as from Cloud to a file: its threads may be another's.
    watch(
      () => {
        const store = storeRef.value
        return threadsAllowedIn(store)
          ? { id: threadsDocumentId(store), home: homeOf(store) }
          : null
      },
      (next, before) => {
        // A document that moved, as from Cloud to a file, leaves the room it was in.
        if (next?.id && next.id === before?.id && next.home !== before.home) leaveKeptRoom(next.id)
        if ((next?.id ?? null) !== live.documentId || next?.home !== before?.home)
          openRoom(next?.id ?? null)
      },
      { immediate: true }
    )
    // A tab that closes, or whose document moves, takes its document out of the rooms kept.
    watch(
      () =>
        getTabsSnapshot()
          .map((tab) => `${tab.id}:${threadsDocumentId(tab.store) ?? ''}:${homeOf(tab.store)}`)
          .join('|'),
      leaveClosedRooms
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
  })
}

/**
 * The Companion, told this tab has the document open (`threads.subscribe`), so what it writes
 * for the document's threads comes here; null when it cannot be reached.
 */
export async function companionFor(documentId: string): Promise<CompanionClient | null> {
  const client = await companion()
  if (!client) return null
  if (!live.cursors.has(documentId)) await subscribe(client, documentId)
  else if (directs(documentId)) await client.request('threads.subscribe', { documentId })
  return client
}

/**
 * Sends a person's message (05 §5.6): a thread not sent yet is created in the document's threads
 * and its first run starts; a thread that exists gets its next turn. Resolves with the run the
 * Companion gave it. `signal` holds it back while the Companion has not been asked.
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
  },
  signal?: AbortSignal
): Promise<string | null> {
  if (!threadsRunIn(store)) throw new Error('この文書ではスレッドを動かせません')
  live.sending.set(thread.id, { role: 'user', author, text, layers, ...attached })
  // One just taken back leaves the thread first.
  await takenBack(thread.id)
  const documentId = ensureThreadsDocumentId(store)
  // One that waited in line may go from behind another tab, which stays in front.
  if (live.documentId !== documentId && inFront(store)) openRoom(documentId)
  const opened = openThreadsRoom(documentId)
  await opened.ready
  await agentsSettled(opened)
  // The Companion reads the thread through this page, which answers only while in step.
  await whenInStep(documentId)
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
  // Only editors send (03 §2.8); in Cloud, runs and threads name the account (03 §5.3).
  const permission = store.state.hostRestrictions.readOnly ? 'view' : 'edit'
  const account = noticeAccount()
  signal?.throwIfAborted()
  await versionBeforeSending(store, opened, record, thread)
  signal?.throwIfAborted()
  if (record) {
    const answer = await client.request('threads.send', {
      documentId,
      id: thread.id,
      author,
      message,
      settings,
      permission,
      account
    })
    void noticeSent(record, thread.id, text)
    live.choices.delete(thread.id)
    return acceptedRun(answer)
  }
  const agent =
    opened.agents().find((candidate) => candidate.name === thread.agent.name) ??
    opened.agents().at(0)
  if (!agent) throw new Error('エージェントがありません')
  const answer = await client.request('threads.create', {
    documentId,
    id: v.parse(threadIdSchema, thread.id),
    agent: agent.id,
    anchors: thread.anchorNodeId ? [thread.anchorNodeId] : [],
    ...(thread.pageId ? { page: thread.pageId } : {}),
    origin: { kind: 'user', by: author },
    title: thread.title,
    author,
    firstMessage: message,
    settings,
    permission,
    account
  })
  void noticeSent(null, thread.id, text)
  live.choices.delete(thread.id)
  // Only now is it kept in the document's threads; until then it showed from here.
  unsentThreads.delete(thread.id)
  return acceptedRun(answer)
}

/** An effort or mode chosen in a thread's composer; it goes with the next message. */
export function chooseLiveSetting(thread: MockThread, key: 'effort' | 'mode', value: string) {
  const chosen: RunSettings = { ...live.choices.get(thread.id) }
  if (key === 'effort') chosen.effort = value
  else {
    const parsed = v.safeParse(permissionModeSchema, value)
    if (!parsed.success) return
    chosen.mode = parsed.output
  }
  live.choices.set(thread.id, chosen)
  refresh()
}

/**
 * A model chosen in a thread's composer, and with it the CLI that has it, which may be another
 * than the thread ran on so far: the conversation goes on there. The effort stays where the model
 * takes it; else the model brings its own.
 */
export function chooseLiveModel(thread: MockThread, cli: CLIName, id: string) {
  const model = liveModel(cli, id)
  const { effort: before } = liveSession(thread)
  const effort = model?.efforts.includes(before) ? before : model?.defaultEffort
  const { mode } = live.choices.get(thread.id) ?? {}
  live.choices.set(thread.id, { cli, model: id, ...(effort && { effort }), ...(mode && { mode }) })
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

export { liveModel, liveModels, liveSkills, menuModels, modelLabel } from './models'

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
  if (!threadsRunIn(store)) return null
  const documentId = ensureThreadsDocumentId(store)
  if (live.documentId !== documentId) openRoom(documentId)
  const opened = openThreadsRoom(documentId)
  await opened.ready
  await agentsSettled(opened)
  return opened
}

/** The document whose threads are open, if any. */
export function liveDocumentId(): string | null {
  return live.documentId
}

export { ageLabel } from './labels'
