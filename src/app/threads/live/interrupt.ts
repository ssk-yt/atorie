import * as v from 'valibot'

import type { MockThread } from '@/app/threads/mock/store'

import { companion } from './session'
import { live } from './state'
import { holdAllWaiting, holdWaiting } from './waiting'

/** Stops the thread's run (05 §5.6, the stop button). */
export async function interruptLive(thread: MockThread) {
  holdWaiting(thread.id)
  const client = await companion()
  if (client && live.documentId)
    await client.request('threads.interrupt', { documentId: live.documentId, id: thread.id })
}

/**
 * Stops every run on this machine, in any document, and those waiting for their turn (fork,
 * `threads.interruptAll`); how many it stopped.
 */
export async function interruptAllLive(): Promise<number> {
  holdAllWaiting()
  live.starting.clear()
  const client = await companion()
  if (!client) return 0
  const answer = v.safeParse(
    v.object({ stopped: v.number() }),
    await client.request('threads.interruptAll', {})
  )
  return answer.success ? answer.output.stopped : 0
}
