import { RPC_ERROR, RPCError } from '#threads/protocol/errors'
import { RUNNER_LOST, UNRESPONSIVE_AFTER_MS, type TakeoverRefusal } from '#threads/protocol/locks'
import {
  transcriptLineSchema,
  type CLIName,
  type ThreadNotification,
  type ThreadRunner,
  type TranscriptLine
} from '#threads/protocol/schema'
import {
  peerSilenceResultSchema,
  type ThreadsTakeoverParams
} from '#threads/protocol/takeover/schema'
import type { ThreadsStore } from '#threads/store/db'
import * as v from 'valibot'

import { sleep } from '@open-pencil/std/timing'

import type { DocumentChannel } from './context'
import { unansweredLine } from './lines'
import { log, type Turn, type Warm } from './process-io'
import type { Records } from './records'

/** Who a page is, as a lock names it. */
export type Peer = { peer: string; user: string; account?: string }

/** A run that stopped while no tab could write, and its person's message if it was not shared. */
type StaleRun = {
  threadId: string
  runId: string
  person: TranscriptLine | null
  /** An earlier Companion's on this machine, which stopped with the run going. */
  earlier?: true
}

const loadedSchema = v.object({ lines: v.array(transcriptLineSchema) })

const lockedDataSchema = v.object({ runner: v.object({ peer: v.string(), user: v.string() }) })

/** Who holds the lock, as a write refused for it says (`-32006`), or null when no one does. */
export function holderIn(refused: RPCError): Peer | null {
  const held = v.safeParse(lockedDataSchema, refused.data)
  return held.success ? held.output.runner : null
}

function refuse(reason: TakeoverRefusal, message: string): never {
  throw new RPCError(RPC_ERROR.takeoverRefused, message, { reason })
}

/** The person's message of a turn, while the CLI's own line for it is not shared yet. */
function personOf(cli: CLIName, turn: Turn): TranscriptLine | null {
  if (!turn.humanPending) return null
  const { author, message, via, started } = turn
  return unansweredLine(cli, turn.runId, { author, message, via, at: started })
}

/**
 * A thread's lock, the runner its record names (03 §2.7): whether it is this machine's, whether a
 * run still holds it, a run that lost it, taking it over from a runner gone silent, and letting go
 * of the locks of runs that stopped while no tab could write.
 */
export function createLocks(options: {
  records: Records
  broadcast(notification: ThreadNotification): void
  ownsPeer(peer: string): boolean
  /** Stops a thread's run now: its permission boxes close and its process is interrupted. */
  stopRun(threadId: string): void
  takeoverAfterMs: number
  lockSettleMs: number
  /** Forgets the lines of a run that waited to be shared: another machine has the thread. */
  dropLines(threadId: string, runId: string): void
  /** Where the runs an earlier Companion left are kept, and this one's until they are settled. */
  unsettled?: ThreadsStore['unsettled']
}) {
  const { readThread, patch, setState } = options.records
  /** Runs that stopped with no tab to clear their lock, by document. */
  const stale = new Map<string, StaleRun[]>()
  for (const { documentId, threadId, runId } of options.unsettled?.list() ?? [])
    stale.set(documentId, [
      ...(stale.get(documentId) ?? []),
      { threadId, runId, person: null, earlier: true }
    ])

  /** No one holds it, or this machine does. */
  const mine = (runner: ThreadRunner | undefined) => !runner || options.ownsPeer(runner.peer)

  /**
   * What a run that lost its lock to another machine leaves (03 §2.7): the lines it wrote that the
   * taker never had go, and the person's message stays, unanswered.
   */
  async function yieldRun(warm: Warm, turn: Turn) {
    const { channel, documentId, threadId } = warm
    const record = await readThread(channel, documentId, threadId).catch(() => null)
    const taken = record?.takenOver?.run === turn.runId ? record.takenOver : undefined
    await channel.request('data.lines.lost', {
      documentId,
      threadId,
      runId: turn.runId,
      after: taken?.after
    })
    const person = personOf(warm.cli, turn)
    if (person)
      await channel.request('data.lines.append', { documentId, threadId, lines: [person] })
  }

  /**
   * Gives up the turn's run (03 §2.7): someone else holds the lock now (`by`, or no one), or no tab
   * could write for too long (`appGone`). It stops, and what it would write from here is dropped.
   */
  function loseLock(warm: Warm, turn: Turn, by: Peer | null, why: 'taken' | 'appGone') {
    if (turn.lost) return
    turn.lost = why
    const { documentId, threadId } = warm
    log(
      threadId,
      why === 'taken'
        ? `lock taken by ${by?.user ?? 'someone'}: stopping`
        : 'no tab came back: stopping'
    )
    options.broadcast({
      method: 'thread.lockLost',
      params: {
        documentId,
        threadId,
        runId: turn.runId,
        by: by && { peer: by.peer, user: by.user }
      }
    })
    options.stopRun(threadId)
    options.dropLines(threadId, turn.runId)
    if (why === 'appGone') {
      const runs = stale.get(documentId) ?? []
      runs.push({ threadId, runId: turn.runId, person: personOf(warm.cli, turn) })
      stale.set(documentId, runs)
      return
    }
    options.unsettled?.settled(turn.runId)
    void yieldRun(warm, turn).catch((error: unknown) =>
      log(threadId, `could not drop what the run wrote unseen: ${String(error)}`)
    )
  }

  return {
    mine,
    loseLock,
    yieldRun,

    /**
     * Whether the turn still holds its thread's lock, read again before it uses a tool (03 §2.7):
     * it stops at once when another machine took the thread, or won it at the same moment.
     */
    async holdsLock(warm: Warm): Promise<boolean> {
      const turn = warm.turn
      if (!turn) return true
      if (turn.lost) return false
      const record = await readThread(warm.channel, warm.documentId, warm.threadId).catch(
        () => null
      )
      if (!record || record.runner?.run === turn.runId) return true
      loseLock(warm, turn, record.runner ?? null, 'taken')
      return false
    },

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
      const loaded = v.safeParse(
        loadedSchema,
        await channel.request('data.lines.load', { documentId, threadId: id })
      )
      // The last line this machine has: the runner's machine drops what it wrote after it.
      const after = loaded.success ? loaded.output.lines.at(-1)?.uuid : undefined
      const since = new Date().toISOString()
      await patch(channel, documentId, id, {
        runner: { ...who, since },
        ...(runner.run ? { takenOver: { run: runner.run, after } } : {})
      })
      await setState(channel, documentId, id, 'error', RUNNER_LOST)
      // Another machine may have taken it at the same moment: the room settles on one.
      await sleep(options.lockSettleMs)
      const settled = (await readThread(channel, documentId, id)).runner
      if (settled?.peer !== who.peer || settled.since !== since)
        refuse('lost_race', 'Someone else took the thread first')
      return { ok: true }
    },

    /**
     * A tab with the document is back: the runs that stopped meanwhile leave the person's message
     * that was not shared yet, and let go of their locks, or drop what another machine that took
     * the thread never had; the thread shows as stopped (01 FR-H11).
     */
    async releaseStale(
      channel: DocumentChannel,
      documentId: string,
      running: (id: string) => boolean
    ) {
      const runs = stale.get(documentId)
      if (!runs) return
      stale.delete(documentId)
      for (const run of runs) {
        const { threadId, runId } = run
        if (running(threadId)) {
          options.unsettled?.settled(runId)
          continue
        }
        const record = await readThread(channel, documentId, threadId).catch(() => null)
        if (!record) {
          // Not read this time, or not in this page's copy yet: looked at again with the next tab.
          stale.set(documentId, [...(stale.get(documentId) ?? []), run])
          continue
        }
        if (record.runner?.run === runId) {
          if (run.person)
            await channel.request('data.lines.append', {
              documentId,
              threadId,
              lines: [run.person]
            })
          await setState(channel, documentId, threadId, 'error', RUNNER_LOST, {
            clear: ['runner'],
            run: runId
          })
          options.unsettled?.settled(runId)
          continue
        }
        const taken = record.takenOver?.run === runId ? record.takenOver : undefined
        options.unsettled?.settled(runId)
        // It ended, and only the note of it was left: what it wrote stays.
        if (run.earlier && !taken) continue
        await channel.request('data.lines.lost', {
          documentId,
          threadId,
          runId,
          after: taken?.after
        })
        if (run.person)
          await channel.request('data.lines.append', { documentId, threadId, lines: [run.person] })
      }
    }
  }
}
