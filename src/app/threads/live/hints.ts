import * as v from 'valibot'

import { threadIdSchema } from '@open-pencil/threads/protocol'

import { companionClient } from '@/app/threads/companion/runtime'
import type { MockThread } from '@/app/threads/mock/store'

import { openThreadsRoom } from './room'
import { setLiveCeiling } from './scheduler'
import { companion, liveDocumentId } from './session'

/*
 * What the app tells the Companion so it can run threads well (02 §2.2): the ceiling, that
 * someone is typing, and where each thread's window is.
 */

/** The most threads one machine may run at once, as the Companion allows (05 §11.1). */
export const MAX_PARALLEL = 10

/** How many threads this machine runs at once (05 §11.1 全般). */
export async function setMaxParallel(maxParallel: number) {
  const client = await companion()
  if (client) await setLiveCeiling(client, maxParallel)
}

/** When a thread was last said to be typed in, so it is said once in a while, not per key. */
const typedAt = new Map<string, number>()
const TYPING_EVERY_MS = 10_000

/**
 * Someone types in a thread's composer: its CLI starts now, so sending finds it up (02 §2.2,
 * `threads.typing`). Only for a thread already in the document's threads.
 */
export function typingLive(thread: MockThread) {
  const documentId = liveDocumentId()
  if (!documentId || !openThreadsRoom(documentId).thread(thread.id)) return
  const last = typedAt.get(thread.id) ?? 0
  if (Date.now() - last < TYPING_EVERY_MS) return
  typedAt.set(thread.id, Date.now())
  void (async () => {
    const client = await companion()
    await client?.request('threads.typing', { documentId, id: thread.id, typing: true })
  })().catch((error: unknown) => console.warn('[threads] typing', error))
}

/** Where each thread's window is, as `ui.focus` tells the Companion (03 §2.4). */
const places = new Map<string, { open: boolean; visible: boolean; focused: boolean }>()
const placeTimers = new Map<string, ReturnType<typeof setTimeout>>()
const PLACE_SETTLE_MS = 200

/**
 * A thread's window opened, closed, folded, or its composer took or lost the focus: the
 * Companion keeps the thread's CLI up for longer or shorter (02 §2.2, the grace period).
 */
export function placeWindow(
  threadId: string,
  place: Partial<{ open: boolean; visible: boolean; focused: boolean }>
) {
  const next = { open: false, visible: false, focused: false, ...places.get(threadId), ...place }
  places.set(threadId, next)
  clearTimeout(placeTimers.get(threadId))
  // A window that opens and focuses at once says so once.
  placeTimers.set(
    threadId,
    setTimeout(() => {
      placeTimers.delete(threadId)
      const client = companionClient()
      if (!client || !v.is(threadIdSchema, threadId)) return
      void client.request('ui.focus', { threadId, ...next }).catch(() => undefined)
    }, PLACE_SETTLE_MS)
  )
}
