import type { DBSchema } from 'idb'

import {
  combineRunChanges,
  emptyRunChanges,
  runChangeCount,
  runChangesOf,
  settleRunChanges,
  type RunChanges
} from '@open-pencil/core'
import type { RunRecord, RunTrigger } from '@open-pencil/threads/protocol'

import { onOwnedStep } from '@/app/automation/execution/owners'
import type { EditorStore } from '@/app/editor/active-store'
import { APP_DATABASE_NAMES, connectAppDatabase, defineAppDatabase } from '@/app/storage/idb'
import { MOCK_THREADS } from '@/app/threads/mock/store'

import { followLayerChanges, noteAgentChange } from './changed'
import { designMark } from './design-arrival'
import type { ThreadsRoom } from './room'

interface ThreadRunDatabase extends DBSchema {
  changes: { key: string; value: RunChanges }
}

const database = connectAppDatabase(
  defineAppDatabase<ThreadRunDatabase>({
    name: APP_DATABASE_NAMES.threadRuns,
    version: 1,
    callbacks: {
      upgrade(upgrading) {
        if (!upgrading.objectStoreNames.contains('changes')) upgrading.createObjectStore('changes')
      }
    }
  })
)

/**
 * Tools that reach outside the thread: comments others may have read, and messages or threads
 * other agents may have acted on. A run that called one cannot be taken back (05 §6.1).
 */
export const OUTWARD_TOOLS: ReadonlySet<string> = new Set([
  'add_comment',
  'reply_to_comment',
  'resolve_comment',
  'post_to_thread',
  'start_thread'
])

/** A run going on this machine: what started it, what it changed, and what it sent out. */
interface RunLog {
  runId: string
  trigger: RunTrigger
  startedBy: string
  startedAt: string
  store: EditorStore | null
  changes: RunChanges
  outbound: Set<string>
  threadBefore?: RunRecord['threadBefore']
}

/** Runs going now, by thread. */
const logs = new Map<string, RunLog>()
/** Every run this page heard start. */
const began = new Set<string>()
/** Changes of runs that ended here, read from IndexedDB once. */
const kept = new Map<string, RunChanges>()

const CHAT_OWNER = 'chat:'

/** A thread's run takes each edit its session records (`stepOwnerOf`: `chat:<thread hex>`). */
onOwnedStep((store, owner, change) => {
  if (!owner.startsWith(CHAT_OWNER)) return
  const threadId = `t_${owner.slice(CHAT_OWNER.length)}`
  followLayerChanges(store)
  const agent = MOCK_THREADS.find((thread) => thread.id === threadId)?.agent.name
  if (agent) noteAgentChange(store, change, agent)
  const log = logs.get(threadId)
  if (!log) return
  log.store = store
  log.changes = combineRunChanges(log.changes, runChangesOf(change))
})

/** A thread's run started on this machine (`run.started`). */
export function beginRun(
  room: ThreadsRoom | null,
  threadId: string,
  run: { runId: string; trigger: RunTrigger; startedBy: string }
): void {
  // Sent again after a reconnect: the run already has its log.
  if (logs.get(threadId)?.runId === run.runId) return
  const record = room?.thread(threadId)
  began.add(run.runId)
  logs.set(threadId, {
    ...run,
    threadBefore: record ? { title: record.title, summary: record.summary } : undefined,
    startedAt: new Date().toISOString(),
    store: null,
    changes: emptyRunChanges(),
    outbound: new Set()
  })
}

/** A tool a thread's session called (`chat` is the thread's hex); outward ones are kept. */
export function noteThreadToolCall(chat: string, toolName: string): void {
  if (OUTWARD_TOOLS.has(toolName)) logs.get(`t_${chat}`)?.outbound.add(toolName)
}

/**
 * A thread's run ended (`run.ended`): what it changed, read as the document holds it now, is kept
 * on this machine, and its record goes into the threads (04 §1.4).
 */
export async function endRun(
  room: ThreadsRoom,
  threadId: string,
  ended: { runId: string; result: RunRecord['result']; keptBy: string }
): Promise<void> {
  const log = logs.get(threadId)
  if (!log || log.runId !== ended.runId) return
  logs.delete(threadId)
  // An end heard again, as after a reconnect, leaves the record as it was.
  if (room.run(log.runId)) return
  const changes = log.store ? settleRunChanges(log.store.graph, log.changes) : log.changes
  kept.set(log.runId, changes)
  await (await database.open()).put('changes', changes, log.runId)
  room.putRun({
    id: log.runId,
    threadId,
    seq: (room.runs(threadId).at(-1)?.seq ?? 0) + 1,
    trigger: log.trigger,
    startedBy: log.startedBy,
    startedAt: log.startedAt,
    endedAt: new Date().toISOString(),
    result: ended.result,
    changes: { count: runChangeCount(changes), steps: changes.stepCount, keptBy: ended.keptBy },
    // Read this late, it counts the last edits too, which reach the room a moment after they are made.
    design: log.store ? designMark(log.store) : undefined,
    outbound: [...log.outbound],
    threadBefore: log.threadBefore
  })
}

/** What a run that ended on this machine changed, or null for a run that ran elsewhere. */
export async function keptRunChanges(runId: string): Promise<RunChanges | null> {
  const known = kept.get(runId)
  if (known) return known
  const stored = await (await database.open()).get('changes', runId)
  if (stored) kept.set(runId, stored)
  return stored ?? null
}

/** Whether this page heard the run start, so its record comes when it ends. */
export function beganHere(runId: string): boolean {
  return began.has(runId)
}

/** Whether a thread's run is going on this machine now. */
export function runningHere(threadId: string): boolean {
  return logs.has(threadId)
}
