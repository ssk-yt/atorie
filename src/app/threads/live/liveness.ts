import { useIntervalFn } from '@vueuse/core'
import * as v from 'valibot'
import type { Awareness } from 'y-protocols/awareness'

import { SECOND_MS } from '@open-pencil/std/timing'
import {
  TAKEOVER_AFTER_MS,
  UNRESPONSIVE_AFTER_MS,
  type ThreadRecord
} from '@open-pencil/threads/protocol'

import type { MockThread } from '@/app/threads/mock/store'

import { PEER_ID } from './peer'
import type { ThreadsRoom } from './room'
import { live } from './state'

/*
 * Whether the machines in the open document's threads room still answer (03 §2.7, §4.2): a page
 * counts as alive while its presence carries a Companion. Times are this page's own, so another
 * machine's clock does not matter.
 */

/** How often the windows look again at how long a runner has been silent. */
const LOOK_AGAIN_MS = 10 * SECOND_MS

const presenceSchema = v.object({
  openfigma: v.object({
    peer: v.string(),
    companion: v.object({ beat: v.string() })
  })
})

/** When each page was last seen with its Companion alive. */
const lastSeen = new Map<string, number>()
/** When this page joined the room; a page never seen since counts as silent from then. */
let joinedAt: number | null = null

/**
 * Follows who is alive in a threads room's `awareness` until the returned function stops it;
 * `lookAgain` runs every few seconds, for the windows to show a runner going silent.
 */
export function watchPeers(awareness: Awareness, lookAgain: () => void): () => void {
  lastSeen.clear()
  joinedAt = Date.now()
  const note = () => {
    const now = Date.now()
    for (const state of awareness.getStates().values()) {
      const parsed = v.safeParse(presenceSchema, state)
      if (parsed.success) lastSeen.set(parsed.output.openfigma.peer, now)
    }
  }
  // Every page renews its presence on its own every few seconds, so a page that stops renewing
  // drops out of the states, and one whose Companion stopped no longer carries it.
  awareness.on('update', note)
  note()
  const { pause } = useIntervalFn(lookAgain, LOOK_AGAIN_MS)
  return () => {
    awareness.off('update', note)
    pause()
    joinedAt = null
    lastSeen.clear()
  }
}

/** How long a page has been silent in the room; nothing outside a room is. */
export function silentFor(peer: string): number {
  if (joinedAt === null) return 0
  return Math.max(0, Date.now() - Math.max(lastSeen.get(peer) ?? 0, joinedAt))
}

/**
 * How a runner on another machine is doing (05 §9.3): `unresponsive` after a minute of silence,
 * `silent` once its thread may be taken over; undefined while it answers.
 */
export function runnerHealth(peer: string): 'unresponsive' | 'silent' | undefined {
  const silent = silentFor(peer)
  if (silent >= TAKEOVER_AFTER_MS) return 'silent'
  if (silent >= UNRESPONSIVE_AFTER_MS) return 'unresponsive'
  return undefined
}

/** Whose machine holds a thread's lock, and whether it still answers (05 §9.3). */
export function runnerOf(record: ThreadRecord): MockThread['runner'] {
  const runner = record.runner
  if (!runner) return undefined
  const mine = runner.peer === PEER_ID
  const health = mine ? undefined : runnerHealth(runner.peer)
  return health ? { user: runner.user, mine, health } : { user: runner.user, mine }
}

/**
 * Drops what another machine streamed of a run it no longer runs (03 §4.3): its lock moved, or
 * it went quiet, so the rest of that reply will not come; the transcript has what was written.
 */
export function dropStaleStreams(room: ThreadsRoom): boolean {
  let dropped = false
  for (const [threadId, run] of live.runs) {
    if (!run.peer) continue
    const runner = room.thread(threadId)?.runner
    if (runner?.peer === run.peer && !runnerHealth(run.peer)) continue
    live.runs.delete(threadId)
    dropped = true
  }
  return dropped
}
