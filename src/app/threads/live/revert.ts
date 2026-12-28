import { compact, uniq } from 'es-toolkit'

import {
  combineRunChanges,
  emptyRunChanges,
  revertRunChanges,
  type RevertResult,
  type RunChanges
} from '@open-pencil/core'
import type { OutgoingMessage, RunRecord, TranscriptLine } from '@open-pencil/threads/protocol'

import { recordAgentEdit } from '@/app/automation/execution/editor'
import { acquireDocumentEdit } from '@/app/automation/execution/lock'
import type { EditorStore } from '@/app/editor/active-store'

import type { ThreadsRoom } from './room'
import { keptRunChanges, runningHere } from './runs'

/** The last exchange of a thread (04 §4.4): a person's message and every line and run after it. */
export interface Exchange {
  message: TranscriptLine
  /**
   * Its first line in the transcript: the message, or a notice the Companion wrote for one of its
   * runs just before it, such as the model it fell back to, which leaves with it.
   */
  from: string
  runs: RunRecord[]
  /** The layers and variables its runs changed. */
  count: number
  /** Tools its runs called that reach outside the thread; any of them keeps it from being undone. */
  outbound: string[]
  /** Why it cannot be taken back on this machine, worded for the person. */
  blocked?: string
}

/** A person's own message: written by someone, not passed on from another thread. */
function isPersonMessage(line: TranscriptLine): boolean {
  return line.type === 'user' && line.author !== undefined && !line.via
}

/** A line the Companion wrote about one of `runIds`, such as the model a run fell back to. */
function isNoticeOf(line: TranscriptLine | undefined, runIds: string[]): boolean {
  return Boolean(line?.notice && line.runId && runIds.includes(line.runId))
}

/** The thread's last exchange, when `me` started it; someone else's exchange is theirs to undo. */
export function lastExchange(room: ThreadsRoom, threadId: string, me: string): Exchange | null {
  // With lines still to be read, the last one here may not be the last one said.
  if (room.unreadLines(threadId) > 0) return null
  const lines = room.lines(threadId)
  const start = lines.findLastIndex(isPersonMessage)
  const message = lines.at(start)
  if (start === -1 || !message || message.author !== me) return null
  const runIds = uniq(compact(lines.slice(start).map((line) => line.runId)))
  const runs = compact(runIds.map((id) => room.run(id)))
  let first = start
  while (first > 0 && isNoticeOf(lines[first - 1], runIds)) first--
  const exchange: Exchange = {
    message,
    from: lines[first]?.uuid ?? message.uuid,
    runs,
    count: runs.reduce((sum, run) => sum + run.changes.count, 0),
    outbound: uniq(runs.flatMap((run) => run.outbound))
  }
  if (runs.length < runIds.length) exchange.blocked = 'このやり取りの記録がありません'
  return exchange
}

/** What the exchange's runs changed, as one change; null when one ran on another machine. */
async function exchangeChanges(exchange: Exchange): Promise<RunChanges | null> {
  let combined = emptyRunChanges()
  for (const run of exchange.runs) {
    const changes = await keptRunChanges(run.id)
    if (changes) combined = combineRunChanges(combined, changes)
    else if (run.changes.count > 0) return null
  }
  return combined
}

/** The thread's title and summary go back to what they were before the exchange. */
function restoreSummary(room: ThreadsRoom, threadId: string, before: RunRecord['threadBefore']) {
  const record = room.thread(threadId)
  if (!record || !before) return
  const next = { ...record, title: before.title, updatedAt: new Date().toISOString() }
  if (before.summary === undefined) delete next.summary
  else next.summary = before.summary
  room.putThread(next)
}

/** Why the exchange cannot be taken back now, if it cannot. */
function refusal(room: ThreadsRoom, threadId: string, exchange: Exchange | null): string | null {
  if (!exchange) return '取り消せるのは、自分が送った最後のやり取りだけです'
  if (exchange.blocked) return exchange.blocked
  if (exchange.outbound.length > 0) return 'このやり取りは外へ送っているので取り消せません'
  if (threadRunning(room, threadId)) return '実行中は取り消せません'
  return null
}

/**
 * Whether the thread's run is still going: on this machine, or as its record says, which the
 * Companion settles a moment after the run's own end.
 */
export function threadRunning(room: ThreadsRoom, threadId: string): boolean {
  const state = room.thread(threadId)?.state
  return runningHere(threadId) || state === 'active' || state === 'pending'
}

/**
 * What taking the exchange back would put back and what it would overwrite (`threads.revert`
 * `dryRun`, 05 §6.3), or null when it cannot be taken back.
 */
export async function previewExchange(
  store: EditorStore,
  room: ThreadsRoom,
  threadId: string,
  me: string
): Promise<RevertResult | null> {
  await room.linesReady(threadId)
  const exchange = lastExchange(room, threadId, me)
  if (refusal(room, threadId, exchange) || !exchange) return null
  const changes = await exchangeChanges(exchange)
  return changes ? revertRunChanges(store.graph, changes, { dryRun: true }) : null
}

/**
 * Takes the thread's last exchange back (04 §4.4): the document changes its runs made, as one
 * undo step, where nobody changed them since unless `force`; then its lines leave the transcript
 * and its runs are marked undone. Returns the message that started it, for the composer.
 */
export async function revertExchange(
  store: EditorStore,
  room: ThreadsRoom,
  threadId: string,
  me: string,
  force: boolean
): Promise<{ message: OutgoingMessage; result: RevertResult }> {
  await room.linesReady(threadId)
  const exchange = lastExchange(room, threadId, me)
  const refused = refusal(room, threadId, exchange)
  if (refused || !exchange) throw new Error(refused ?? '取り消せません')
  const changes = await exchangeChanges(exchange)
  if (!changes) throw new Error('このやり取りは別のマシンで動いたので、ここでは取り消せません')
  const release = await acquireDocumentEdit(store)
  let result: RevertResult
  try {
    result = await recordAgentEdit(
      store,
      { label: 'スレッドの取り消し', pageId: store.state.currentPageId },
      () => revertRunChanges(store.graph, changes, { force }),
      { afterStep: release }
    )
  } finally {
    release()
  }
  for (const pageId of changes.pageIds)
    if (store.graph.getNode(pageId)) store.runLayoutForNode(pageId)
  store.requestRender()
  const at = new Date().toISOString()
  room.doc.transact(() => {
    restoreSummary(room, threadId, exchange.runs[0]?.threadBefore)
    room.truncateLines(threadId, exchange.from)
    for (const run of exchange.runs)
      room.putRun({ ...run, reverted: { at, by: me, conflicts: result.conflicts.length } })
  })
  return { message: exchange.message.attachments ?? { text: '' }, result }
}

/**
 * Takes back a run stopped before its message reached the transcript: what the Companion noted of
 * it leaves, and its record, if it has one, says it was taken back.
 */
export function dropUnansweredRun(
  room: ThreadsRoom,
  threadId: string,
  runId: string,
  me: string
): void {
  const from = room.lines(threadId).find((line) => line.runId === runId)?.uuid
  const run = room.run(runId)
  room.doc.transact(() => {
    if (from) room.truncateLines(threadId, from)
    if (run)
      room.putRun({ ...run, reverted: { at: new Date().toISOString(), by: me, conflicts: 0 } })
  })
}
