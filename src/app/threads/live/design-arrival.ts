import { SECOND_MS } from '@open-pencil/std/timing'
import type { RunRecord } from '@open-pencil/threads/protocol'

import { roomForStore } from '@/app/collab/rooms'
import type { EditorStore } from '@/app/editor/active-store'

import { isCloudDocument } from './access'
import type { ThreadsRoom } from './room'

/*
 * Whether what a run on another machine changed has reached this page's design (fork, 03 §2.7). The
 * threads and the design sync through rooms of their own, so a run's end may arrive before its last
 * edits: a message sent then would have its agent work on a design from before them. The design's
 * room counts each page's edits, each count right after its edit, so a run's record says how many
 * its page had made, and this page looks for that many.
 */

/** How long a run's record may come after its end; one cut off with its machine leaves none. */
const RECORD_MS = 3 * SECOND_MS
/** How long the changes are waited for before the person is asked what to do. */
export const ARRIVAL_LIMIT_MS = 60 * SECOND_MS

/** Runs the person was told of, or sent on without: not waited for again on this page. */
const waived = new Set<string>()

/** How far the design's room must have come to hold what this page made there, for a run's record. */
export function designMark(store: EditorStore): RunRecord['design'] {
  const session = isCloudDocument(store) ? roomForStore(store) : undefined
  if (!session) return undefined
  const client = String(session.clientId)
  const edits = session.saves.counts().get(client)
  return edits ? { room: session.roomId, client, edits } : undefined
}

/** Whether this page's design holds what `mark` tells of. */
export function designReached(store: EditorStore, mark: RunRecord['design']): boolean {
  if (!mark || !isCloudDocument(store)) return true
  const session = roomForStore(store)
  if (!session) return false
  // A version restored since began another room, which holds that version instead.
  if (session.roomId !== mark.room) return true
  return (session.saves.counts().get(mark.client) ?? 0) >= mark.edits
}

/** Whether the thread's last run changed the design in ways this page does not have yet. */
export function lastRunOnItsWay(store: EditorStore, room: ThreadsRoom, threadId: string): boolean {
  const run = room.runs(threadId).at(-1)
  return !!run && !waived.has(run.id) && !designReached(store, run.design)
}

/** One wait for a run's changes. */
export interface ArrivalWait {
  /** Whether they are here, or nothing more can be known of them. */
  arrived(): boolean
  /** Whether they have been waited for long enough to ask the person. */
  overdue(): boolean
  /** Goes on without them. */
  waive(): void
  stop(): void
}

/**
 * Waits for what a thread's run changed: the one seen on another machine (`runId`), else its last.
 * It asks the design's server for what this page lacks, which also makes good a lost message. A run
 * without a mark, cut off with its machine or of an older app, has that answer to go by alone.
 */
export function waitForDesign(
  store: EditorStore,
  room: ThreadsRoom,
  threadId: string,
  runId: string | null
): ArrivalWait {
  const since = Date.now()
  const session = isCloudDocument(store) ? roomForStore(store) : undefined
  let answered = false
  const stop = session?.askServer(() => {
    answered = true
  })
  const find = () => (runId ? room.run(runId) : room.runs(threadId).at(-1))
  return {
    arrived() {
      const run = find()
      const id = runId ?? run?.id
      if (!id || waived.has(id) || !isCloudDocument(store)) return true
      if (run?.design) return designReached(store, run.design)
      if (!runId || run?.changes.count === 0) return true
      return answered && (!!run || Date.now() - since >= RECORD_MS)
    },
    overdue: () => Date.now() - since >= ARRIVAL_LIMIT_MS,
    waive() {
      const id = runId ?? find()?.id
      if (id) waived.add(id)
    },
    stop: () => stop?.()
  }
}
