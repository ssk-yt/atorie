import { RPC_ERROR, RPCError } from '#threads/protocol/errors'
import { RUNNER_LOST, UNRESPONSIVE_AFTER_MS, type TakeoverRefusal } from '#threads/protocol/locks'
import {
  peerSilenceResultSchema,
  type ThreadRunner,
  type ThreadsTakeoverParams
} from '#threads/protocol/schema'
import * as v from 'valibot'

import { sleep } from '@open-pencil/std/timing'

import type { DocumentChannel } from './context'
import type { Records } from './records'

/** Who a page is, as a lock names it. */
export type Peer = { peer: string; user: string }

function refuse(reason: TakeoverRefusal, message: string): never {
  throw new RPCError(RPC_ERROR.takeoverRefused, message, { reason })
}

/**
 * A thread's lock, the runner its record names (03 §2.7): whether it is this machine's, taking it
 * over from a runner gone silent, and letting go of the locks of runs that stopped while no tab
 * could write.
 */
export function createLocks(options: {
  records: Records
  ownsPeer(peer: string): boolean
  takeoverAfterMs: number
  lockSettleMs: number
}) {
  const { readThread, patch, setState } = options.records
  /** Threads whose runs stopped with no tab to clear their lock, by document. */
  const stale = new Map<string, Set<string>>()

  /** No one holds it, or this machine does. */
  const mine = (runner: ThreadRunner | undefined) => !runner || options.ownsPeer(runner.peer)

  return {
    mine,

    /**
     * Takes the thread for `who` from a runner silent long enough (03 §2.7 `threads.takeover`).
     * The thread stays stopped (`runner_lost`); the next message goes on from its transcript.
     */
    async takeover(channel: DocumentChannel, params: ThreadsTakeoverParams, who: Peer) {
      const { documentId, id, expected } = params
      const runner = (await readThread(channel, documentId, id)).runner
      if (mine(runner)) return { ok: true }
      if (runner?.peer !== expected.peer || runner.since !== expected.since)
        refuse('lost_race', 'Someone else took the thread first')
      const silence = v.safeParse(
        peerSilenceResultSchema,
        await channel.request('data.peer.silence', { documentId, peer: runner.peer })
      )
      const silentMs = silence.success ? silence.output.silentMs : 0
      if (silentMs < options.takeoverAfterMs) {
        if (silentMs < UNRESPONSIVE_AFTER_MS)
          refuse('runner_alive', 'The machine running the thread still answers')
        refuse('too_early', 'The machine running the thread has not been silent long enough')
      }
      // A box the runner left open needs no wait here: silent this long, its Companion stopped the
      // run a minute after its app left (`APP_GONE_MS`), or cannot answer anything at all.
      const since = new Date().toISOString()
      await patch(channel, documentId, id, { runner: { ...who, since } })
      await setState(channel, documentId, id, 'error', RUNNER_LOST)
      // Another machine may have taken it at the same moment: the room settles on one.
      await sleep(options.lockSettleMs)
      const settled = (await readThread(channel, documentId, id)).runner
      if (settled?.peer !== who.peer || settled.since !== since)
        refuse('lost_race', 'Someone else took the thread first')
      return { ok: true }
    },

    /** A run stopped while no tab could write: its lock goes once a tab is back. */
    noteStale(documentId: string, threadId: string) {
      const threads = stale.get(documentId) ?? new Set()
      threads.add(threadId)
      stale.set(documentId, threads)
    },

    /**
     * A tab with the document is back: the locks this machine still holds on threads it no longer
     * runs go, and those threads show as stopped (01 FR-H11).
     */
    async releaseStale(
      channel: DocumentChannel,
      documentId: string,
      running: (id: string) => boolean
    ) {
      const threads = stale.get(documentId)
      if (!threads) return
      stale.delete(documentId)
      for (const id of threads) {
        if (running(id)) continue
        const record = await readThread(channel, documentId, id).catch(() => null)
        if (!record?.runner || !options.ownsPeer(record.runner.peer)) continue
        await patch(channel, documentId, id, {}, ['runner'])
        await setState(channel, documentId, id, 'error', RUNNER_LOST)
      }
    }
  }
}
