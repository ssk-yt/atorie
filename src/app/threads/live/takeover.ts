import * as v from 'valibot'

import { RPC_ERROR } from '@open-pencil/threads/protocol'

import type { MockThread } from '@/app/threads/mock/store'

import { noticeAccount, noticeTakenOver, roomAccountName } from './notices'
import { companionFor, liveRoom } from './session'
import { live } from './state'

/* The lock of a thread another machine runs, from this machine's side (03 §2.7, 05 §9.2, §9.3). */

const lockedSchema = v.object({ code: v.literal(RPC_ERROR.locked) })
const takeoverRefusedSchema = v.object({
  code: v.literal(RPC_ERROR.takeoverRefused),
  data: v.object({ reason: v.picklist(['runner_alive', 'too_early', 'lost_race']) })
})

/** Whether sending failed because another machine holds the thread (03 §2.7 `-32006`). */
export function refusedAsLocked(error: unknown): boolean {
  return v.is(lockedSchema, error)
}

const busySchema = v.object({ code: v.literal(RPC_ERROR.busy) })

/** Whether the Companion refused because the thread runs on this machine now (`-32003`). */
export function refusedAsBusy(error: unknown): boolean {
  return v.is(busySchema, error)
}

/** In Cloud, who takes the thread: the account, and its name for the lock to show (03 §5.3). */
function taker(): { account?: string; author?: string } {
  const account = noticeAccount()
  if (!account) return {}
  return { account, author: roomAccountName() ?? undefined }
}

/**
 * Takes the thread over from a runner whose machine went silent (05 §9.3 「自分のマシンで続ける」):
 * the lock moves here, and the next message runs on this machine from the last recorded line.
 * Rejects with words for the person when the Companion refuses (`-32008`).
 */
export async function takeOverLive(thread: MockThread): Promise<void> {
  const documentId = live.documentId
  const expected = liveRoom()?.thread(thread.id)?.runner
  if (!documentId || !expected) return
  const client = await companionFor(documentId)
  if (!client) throw new Error('Companion に接続できません')
  try {
    await client.request('threads.takeover', { documentId, id: thread.id, expected, ...taker() })
    noticeTakenOver(expected, liveRoom()?.thread(thread.id) ?? null)
  } catch (error) {
    const refused = v.safeParse(takeoverRefusedSchema, error)
    if (!refused.success) throw error
    const reason = refused.output.data.reason
    if (reason === 'lost_race') throw new Error('ほかの人が先に引き継ぎました')
    if (reason === 'runner_alive') throw new Error(`${expected.user} のマシンがまた応答しています`)
    throw new Error('まだ引き継げません。もうしばらく待ってください')
  }
}
