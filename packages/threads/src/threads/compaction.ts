import { COMPACT_OVER_BYTES } from '#threads/protocol/compaction'
import type { RunHandle, RunResult } from '#threads/runners/types'

import { log, type Warm } from './process-io'

/** What tells Claude Code to summarize the conversation so far and go on from the summary. */
const COMPACT_COMMAND = '/compact'

/**
 * Has a thread's CLI summarize a conversation that grew too long, as the turn that made it so
 * ends: in the same run, so its lines go to the transcript, the lock holds, and stopping the run
 * stops it. The turn's own outcome stands whatever comes of it.
 */
export function createCompaction(overBytes = COMPACT_OVER_BYTES) {
  return async function compactIfLong(
    warm: Warm,
    active: { handle?: RunHandle },
    outcome: RunResult
  ): Promise<void> {
    const { turn, threadId } = warm
    if (outcome.result === 'error' || outcome.result === 'interrupted') return
    if (!turn || turn.lost || warm.closed || warm.compactFailed || warm.carried <= overBytes) return
    log(threadId, `summarizing the conversation (${warm.carried} bytes)`)
    turn.compacting = true
    try {
      active.handle = warm.session.send({ prompt: COMPACT_COMMAND, images: [] })
      const { result } = await active.handle.done
      await warm.writing
      // Not tried after every turn of this process when it does not help.
      warm.compactFailed = result !== 'interrupted' && warm.carried > overBytes
      log(threadId, `summarizing ended: ${result} (${warm.carried} bytes)`)
    } catch (error) {
      log(threadId, `could not summarize the conversation: ${String(error)}`)
    }
  }
}
