import type { RunTrigger, Via } from '#threads/protocol/schema'
import type { RunHandle } from '#threads/runners/types'

import type { Peer } from './locks'

/**
 * What a run is for: what started it, a message's origin in another thread, whether it waits, and
 * the page that asked, which the lock names as its runner.
 */
export type RunHow = { trigger: RunTrigger; via?: Via; mode?: 'steer' | 'queue'; who: Peer }

/** A run waiting for its turn to start, or running. */
export type ActiveRun = {
  runId: string
  documentId: string
  handle?: RunHandle
  /** Stopped before its turn started: it never sends. */
  stopped: boolean
  cancel(): void
}
