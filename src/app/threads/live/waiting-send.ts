import { useIntervalFn } from '@vueuse/core'

import { errorMessage } from '@open-pencil/std/errors'
import { RUNNER_LOST } from '@open-pencil/threads/protocol'

import type { EditorStore } from '@/app/editor/active-store'
import { toast } from '@/app/shell/ui'
import { send } from '@/app/threads/mock/rewind'
import { mockUI, type MockLayerRef, type MockThread } from '@/app/threads/mock/store'

import { lastRunOnItsWay, waitForDesign, type ArrivalWait } from './design-arrival'
import { threadsDocumentStore } from './documents'
import { threadsDocumentId } from './identity'
import { PEER_ID } from './peer'
import { openedThreadsRoom } from './room'
import { beganHere, runningHere } from './runs'
import { forgetSent, sentMessages, takeBacks } from './sent'
import { companion } from './session'
import { live } from './state'
import { refusedAsBusy, refusedAsLocked } from './takeover'
import {
  addWaiting,
  holdWaiting,
  releaseWaiting,
  takeWaiting,
  waitingLines,
  type WaitingMessage
} from './waiting'

/*
 * Sending what waits in line behind a thread's run (fork, 05 §5.6). The page looks at the threads
 * with a line a few times a second rather than following each event: a run's end, its record, and
 * the Companion's word arrive apart and in any order. The Companion has the last say: a thread it
 * says still runs keeps the message first in line.
 */

const LOOK_MS = 300
/** Looks a thread must be found at rest for, as a run's end lands before its record. */
const RESTING_LOOKS = 2
/** How long an accepted message may take to start its run before it counts as never started. */
const START_MS = 15_000
/** How long the next try waits after the Companion said the thread still runs. */
const BUSY_MS = 2_000
/** How often a run is told to stop again, should the first have come too early to be heard. */
const STOP_AGAIN_MS = 3_000

/** Where a line's messages go: its thread's document may be behind another tab. */
interface Source {
  store: EditorStore
  thread: MockThread
  rested: number
  notBefore: number
  stopping?: { runId: string | null; at: number }
  /** The run last seen on another machine, whose changes come here apart from its end. */
  elsewhere?: string | null
  /** The wait for those changes, once the thread rests. */
  arrival?: ArrivalWait
}
const sources = new Map<string, Source>()
const looking = useIntervalFn(look, LOOK_MS, { immediate: false })

function follow(store: EditorStore, thread: MockThread): void {
  const known = sources.get(thread.id)
  sources.set(thread.id, { rested: 0, notBefore: 0, ...known, store, thread })
  if (!looking.isActive.value) looking.resume()
}

/** Whether a message to the thread would find its agent at work, or others in line before it. */
export function mustWait(thread: MockThread): boolean {
  const line = waitingLines.get(thread.id)
  if (line && !line.held) return true
  return (
    thread.state === 'active' ||
    !!thread.waiting ||
    (thread.state === 'awaitingInput' && !!thread.runner)
  )
}

/** Whether another machine runs the thread: what waits goes once that run ends, never sooner. */
export function runsElsewhere(thread: MockThread): boolean {
  return (
    !!thread.runner &&
    !thread.runner.mine &&
    (thread.state === 'active' || thread.state === 'awaitingInput')
  )
}

/** Whether the thread's last message from here is still on its way to a run. */
function onItsWay(threadId: string): boolean {
  if (takeBacks.has(threadId)) return true
  const sent = sentMessages.get(threadId)
  if (!sent) return false
  if (!sent.runId || !sent.acceptedAt) return true
  return !beganHere(sent.runId) && Date.now() - sent.acceptedAt < START_MS
}

function atRest(documentId: string | null, threadId: string): boolean {
  if (onItsWay(threadId) || runningHere(threadId)) return false
  const record = documentId ? openedThreadsRoom(documentId)?.thread(threadId) : null
  if (!record) return true
  if (record.state === 'pending') return !record.stateReason?.startsWith('waiting:')
  return record.state !== 'active' && !(record.state === 'awaitingInput' && record.runner)
}

/** Stops the run a message sent at once goes before; never one that came after it. */
async function stopFor(source: Source, documentId: string, threadId: string): Promise<void> {
  const sent = sentMessages.get(threadId)
  // Not with the Companion yet: there is nothing to stop.
  if (takeBacks.has(threadId) || (sent && !sent.runId)) return
  const record = openedThreadsRoom(documentId)?.thread(threadId)
  if (record?.runner && record.runner.peer !== PEER_ID) return
  const runId = live.runs.get(threadId)?.runId ?? sent?.runId ?? null
  const { stopping } = source
  if (stopping && (stopping.runId !== runId || Date.now() - stopping.at < STOP_AGAIN_MS)) return
  source.stopping = { runId, at: Date.now() }
  const inLine = record?.state === 'pending'
  const client = await companion()
  await client?.request('threads.interrupt', { documentId, id: threadId })
  // Out of the scheduler's line before its turn: no run of it will be heard to end.
  if (inLine && runId && !beganHere(runId)) forgetSent(threadId, runId)
}

/** A message that could not go is first in line again. */
function putBack(threadId: string, message: WaitingMessage, error: unknown): void {
  const { author, draft, layers } = message
  addWaiting(threadId, { author, draft, layers }, 0)
  const source = sources.get(threadId)
  // It runs after all, here or on another machine that took it first: still in line.
  if (refusedAsBusy(error) || refusedAsLocked(error)) {
    if (source) source.notBefore = Date.now() + BUSY_MS
    return
  }
  holdWaiting(threadId)
  toast.error(`待っていた指示を送れませんでした: ${errorMessage(error)}`)
}

/** Forgets a source with nothing left to do, and what it waited for. */
function unfollow(threadId: string): void {
  sources.get(threadId)?.arrival?.stop()
  sources.delete(threadId)
}

/** Notes the run another machine has the thread with now, if one does. */
function noteElsewhere(source: Source, documentId: string | null, threadId: string): void {
  const runner = documentId ? openedThreadsRoom(documentId)?.thread(threadId)?.runner : null
  if (!runner) return
  source.elsewhere = runner.peer === PEER_ID ? null : (runner.run ?? null)
  source.arrival?.stop()
  source.arrival = undefined
}

/** Whether the line waits on for what a run elsewhere changed; one that takes too long is held. */
function waitsForDesign(source: Source, documentId: string | null, threadId: string): boolean {
  const room = documentId ? openedThreadsRoom(documentId) : undefined
  const line = waitingLines.get(threadId)
  if (!room || !line) return false
  source.arrival ??= waitForDesign(source.store, room, threadId, source.elsewhere ?? null)
  const behind = !source.arrival.arrived()
  line.behind = behind
  if (!behind || !source.arrival.overdue()) return behind
  // The person knows now: what they send next goes without it.
  source.arrival.waive()
  holdWaiting(threadId)
  toast.warning(
    '別のマシンでの変更がまだ届かないため、指示を保留しました。届いた分だけで進めるときは、待っている指示の「送る」を押してください'
  )
  return true
}

function sendFirst(threadId: string, source: Source, id: number): void {
  const message = takeWaiting(threadId, id)
  if (!message) return
  source.rested = 0
  source.stopping = undefined
  source.elsewhere = null
  source.arrival?.stop()
  source.arrival = undefined
  send(source.thread, message.author, message.layers, {
    draft: message.draft,
    store: source.store,
    refused(error) {
      putBack(threadId, message, error)
      follow(source.store, source.thread)
      return true
    }
  })
}

function lookAt(threadId: string, source: Source): void {
  const line = waitingLines.get(threadId)
  const first = line?.messages.at(0)
  const documentId = threadsDocumentId(source.store)
  // Nothing waits any more, or no tab has the document: the line shows, held, where it opens next.
  if (!line || !first || (documentId && !threadsDocumentStore(documentId))) {
    holdWaiting(threadId)
    unfollow(threadId)
    return
  }
  // Until something is sent there again.
  if (line.held) {
    unfollow(threadId)
    return
  }
  noteElsewhere(source, documentId, threadId)
  if (Date.now() < source.notBefore) return
  if (!atRest(documentId, threadId)) {
    source.rested = 0
    if (first.now && documentId)
      stopFor(source, documentId, threadId).catch((error: unknown) => {
        holdWaiting(threadId)
        toast.error(`エージェントを止められませんでした: ${errorMessage(error)}`)
      })
    return
  }
  source.rested += 1
  if (source.rested < RESTING_LOOKS) return
  const record = documentId ? openedThreadsRoom(documentId)?.thread(threadId) : null
  // One cut off as its machine went away did not fail: what waits goes on with it.
  const failed = record?.state === 'error' && record.stateReason !== RUNNER_LOST
  // A run that failed, as at a usage limit, would fail each message after it too.
  if (failed && !first.now) holdWaiting(threadId)
  else if (!waitsForDesign(source, documentId, threadId)) sendFirst(threadId, source, first.id)
}

function look(): void {
  for (const [threadId, source] of sources) lookAt(threadId, source)
  if (sources.size === 0) looking.pause()
}

/**
 * Puts a message before those that only wait, in the order they were asked to go at once. The
 * first in line stops the run; one behind it does not stop that one's in turn, unread.
 */
function addAtOnce(threadId: string, message: Omit<WaitingMessage, 'id'>): void {
  const line = waitingLines.get(threadId)
  const before = line?.messages.filter(({ atOnce }) => atOnce).length ?? 0
  addWaiting(threadId, { ...message, atOnce: true }, before)
  const first = waitingLines.get(threadId)?.messages.at(0)
  if (first) first.now = true
}

/**
 * Sends what the thread's composer holds: at once when its agent rests, else in line behind the
 * run. `now` puts it first and stops the run (Ctrl+Enter).
 */
export function sendOrWait(
  store: EditorStore,
  thread: MockThread,
  message: { author: string; layers: MockLayerRef[]; now?: boolean }
): void {
  const { author, layers } = message
  const documentId = threadsDocumentId(store)
  const room = documentId ? openedThreadsRoom(documentId) : undefined
  const behind = !!room && lastRunOnItsWay(store, room, thread.id)
  const now = !!message.now && !runsElsewhere(thread) && !behind
  const draft = mockUI.drafts.get(thread.id)
  if (!draft || (!draft.text.trim() && draft.attachments.length === 0)) return
  if (mustWait(thread) || behind) {
    mockUI.drafts.delete(thread.id)
    if (now) addAtOnce(thread.id, { author, draft, layers })
    // Written after a stop, it goes before what the stop held, and lets the rest follow.
    else
      addWaiting(
        thread.id,
        { author, draft, layers },
        waitingLines.get(thread.id)?.held ? 0 : undefined
      )
    releaseWaiting(thread.id)
    follow(store, thread)
    return
  }
  releaseWaiting(thread.id)
  if (waitingLines.has(thread.id)) follow(store, thread)
  send(thread, author, layers, {
    refused(error) {
      // It runs, here or on another machine, which this page had not heard: it waits after all.
      if (!refusedAsBusy(error) && !refusedAsLocked(error)) return false
      addWaiting(thread.id, { author, draft, layers }, 0)
      follow(store, thread)
      return true
    }
  })
}

/**
 * Sends a message in line at once, before the others, stopping the run going now; another
 * machine's is not stopped, and the message goes first once it ends. One that waits for that run's
 * changes goes without them.
 */
export function sendWaitingNow(store: EditorStore, thread: MockThread, id: number): void {
  const message = takeWaiting(thread.id, id)
  if (!message) return
  const { author, draft, layers } = message
  const arrival = sources.get(thread.id)?.arrival
  if (runsElsewhere(thread) || arrival) addWaiting(thread.id, { author, draft, layers }, 0)
  else addAtOnce(thread.id, { author, draft, layers })
  arrival?.waive()
  releaseWaiting(thread.id)
  follow(store, thread)
}
