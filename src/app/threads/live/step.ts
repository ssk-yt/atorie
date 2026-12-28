import { useIntervalFn } from '@vueuse/core'

import { SECOND_MS } from '@open-pencil/std/timing'
import { RPC_ERROR, RPCError } from '@open-pencil/threads/protocol'

import type { ThreadsRoomLink } from './access'

/*
 * Whether this page's copy of a Cloud document's threads is in step with its threads room
 * (03 §2.1, §2.7). Out of step, after a dropped network or a sleep, the copy may be behind: a lock
 * read there may be stale and a line written there may land after what another machine wrote
 * meanwhile. So the page reads and writes nothing the lock guards for the Companion until the
 * room's server has answered again. A document not in Cloud has no room and is always in step.
 */

/** How often the page looks at its clock; a gap far longer means the machine slept. */
const TICK_MS = 2 * SECOND_MS
const SLEPT_MS = 15 * SECOND_MS
/** How long a message waits for the copy to be in step before it is given back. */
const SEND_WAIT_MS = 15 * SECOND_MS

/** Documents in Cloud whose copy is not in step now. */
const outOfStep = new Set<string>()
/** Documents whose room turned this page away for good, being full: they stay out of step. */
const full = new Set<string>()
/** What waits for a document's copy to be in step, by document; told why when it never will be. */
const waiting = new Map<string, Set<(error?: Error) => void>>()

export const THREADS_FULL =
  'スレッドの記録が Cloud の上限に達したため、送れません。文書を開き直しても続くときは、古い記録を減らす必要があります'

function nowInStep(documentId: string): boolean {
  const was = outOfStep.delete(documentId)
  full.delete(documentId)
  for (const go of waiting.get(documentId) ?? []) go()
  waiting.delete(documentId)
  return was
}
/** The rooms followed, with when the page last looked at its clock for each. */
const followed = new Map<string, { link: ThreadsRoomLink; lastTick: number }>()

/** The page's clock jumped since it last looked: the machine slept, and the copy may be behind. */
function wokeUp(documentId: string): boolean {
  const room = followed.get(documentId)
  if (!room) return false
  const now = Date.now()
  const slept = now - room.lastTick > SLEPT_MS
  room.lastTick = now
  if (slept) room.link.resync()
  return slept
}

/**
 * Refuses with `-32014` while the document's copy is out of step; the Companion waits. A request
 * that comes as the machine wakes, before the page's own look at its clock, is refused too.
 */
export function requireInStep(documentId: string): void {
  if (wokeUp(documentId) || outOfStep.has(documentId))
    throw new RPCError(RPC_ERROR.outOfStep, 'This page is not in step with the threads room')
}

/** Whether the document's copy is in step with its room now; one not in Cloud always is. */
export function isInStep(documentId: string): boolean {
  return !outOfStep.has(documentId)
}

/**
 * Resolves once the document's copy is in step with its room, as it is again moments after a
 * dropped connection; rejects with words for the person when it stays out of step.
 */
export function whenInStep(documentId: string, timeoutMs = SEND_WAIT_MS): Promise<void> {
  if (isInStep(documentId)) return Promise.resolve()
  if (full.has(documentId)) return Promise.reject(new Error(THREADS_FULL))
  return new Promise((resolve, reject) => {
    const waiters = waiting.get(documentId) ?? new Set()
    waiting.set(documentId, waiters)
    const timer = setTimeout(() => {
      waiters.delete(go)
      reject(new Error('Cloud と同期できていません。少し待ってから送り直してください'))
    }, timeoutMs)
    const go = (error?: Error) => {
      clearTimeout(timer)
      if (error) reject(error)
      else resolve()
    }
    waiters.add(go)
  })
}

/** The document's room is full and turned this page away: waiting longer changes nothing. */
export function stepLost(documentId: string): void {
  outOfStep.add(documentId)
  full.add(documentId)
  for (const go of waiting.get(documentId) ?? []) go(new Error(THREADS_FULL))
  waiting.delete(documentId)
}

/** A Cloud document opens: out of step until its room joins and its server answers. */
export function awaitStep(documentId: string): void {
  outOfStep.add(documentId)
}

/** The document has no room here, or is no longer open: nothing to keep in step with. */
export function forgetStep(documentId: string): void {
  nowInStep(documentId)
}

/**
 * Follows the room's step until the returned function stops it; `back` runs each time the copy is
 * in step again, for the Companion to send what waited. A clock that jumped means the machine
 * slept: the copy counts as out of step until the server answers again.
 */
export function followStep(
  documentId: string,
  link: ThreadsRoomLink,
  back: () => void
): () => void {
  const stopListening = link.onStep((inStep) => {
    if (!inStep) {
      outOfStep.add(documentId)
      return
    }
    if (nowInStep(documentId)) back()
  })
  followed.set(documentId, { link, lastTick: Date.now() })
  const { pause } = useIntervalFn(() => wokeUp(documentId), TICK_MS)
  return () => {
    stopListening()
    pause()
    followed.delete(documentId)
    nowInStep(documentId)
  }
}
