import { RPC_ERROR, RPCError } from '#threads/protocol/errors'
import {
  transcriptLineSchema,
  type ThreadNotification,
  type ThreadRunner,
  type TranscriptLine
} from '#threads/protocol/schema'
import * as v from 'valibot'

import { SECOND_MS, sleep } from '@open-pencil/std/timing'

import type { DocumentChannel } from './context'
import { chainTip, chainedTo } from './lines'
import type { Records } from './records'

/** The waits between tries of a write the tab failed, as while its page is busy or stalled. */
const RETRY_MS = [0.5, 1, 2, 4, 8].map((seconds) => seconds * SECOND_MS)
/** How often lines no run is waiting for are tried again. */
const LATER_MS = 30 * SECOND_MS
/** The most lines one request carries. */
const LINES_AT_ONCE = 64

const loadedSchema = v.object({ lines: v.array(transcriptLineSchema) })

type Box = { documentId: string; lines: TranscriptLine[]; sending: Promise<unknown> }

/** An answer that trying again does not change: the lock is another's, or no tab came back. */
const isFinal = (error: unknown) =>
  error instanceof RPCError &&
  (error.code === RPC_ERROR.locked || error.code === RPC_ERROR.badState)

/**
 * The transcript lines on their way to the shared record, by thread, in the order the CLI wrote
 * them (fork). The CLI hands its lines over once and forgets them, often a whole exchange at a
 * time, so each stays here until the tab has written it: a tab that fails a write is asked again,
 * and lines a run could not get written go later, without waiting for the thread's next message.
 */
export function createOutbox(options: {
  records: Pick<Records, 'followingChannel' | 'readThread'>
  mine: (runner: ThreadRunner | undefined) => boolean
  /** Whether a run of the thread is going, which writes its lines itself. */
  running: (threadId: string) => boolean
  broadcast: (notification: ThreadNotification) => void
  log: (threadId: string, text: string) => void
  /** Lines that had waited past their run are all in the record now. */
  caughtUp(documentId: string, threadId: string): void
  retryMs?: readonly number[]
  laterMs?: number
}) {
  const retryMs = options.retryMs ?? RETRY_MS
  const boxes = new Map<string, Box>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  /** Drops the thread's lines, or those of one run; the last one out closes the box. */
  function drop(threadId: string, runId?: string) {
    const box = boxes.get(threadId)
    if (!box) return
    box.lines = runId === undefined ? [] : box.lines.filter((line) => line.runId !== runId)
    if (box.lines.length === 0) boxes.delete(threadId)
  }

  /** One request, asked again while the tab fails it; false once it has failed too often. */
  async function send(channel: DocumentChannel, threadId: string, params: object) {
    for (let failed = 0; ; failed++) {
      try {
        await channel.request('data.lines.append', params)
        return true
      } catch (error) {
        if (isFinal(error)) throw error
        options.log(threadId, `could not share lines (try ${failed + 1}): ${String(error)}`)
        if (failed >= retryMs.length) return false
        await sleep(retryMs[failed])
      }
    }
  }

  async function flushBox(
    threadId: string,
    run: string | undefined,
    written: (lines: TranscriptLine[]) => void
  ): Promise<boolean> {
    for (;;) {
      const box = boxes.get(threadId)
      if (!box) return true
      const { documentId } = box
      const channel = options.records.followingChannel(documentId)
      let lines = box.lines.slice(0, LINES_AT_ONCE)
      if (run === undefined) {
        const record = await options.records.readThread(channel, documentId, threadId)
        // Another machine writes the thread now: these wait until it is done.
        if (!options.mine(record.runner)) return false
        // It may have gone on since: they follow what is there, or its lines would be cut off.
        const loaded = v.parse(
          loadedSchema,
          await channel.request('data.lines.load', { documentId, threadId })
        )
        lines = chainedTo(lines, chainTip(loaded.lines))
      }
      if (!(await send(channel, threadId, { documentId, threadId, lines, run }))) return false
      const sent = new Set(lines.map((line) => line.uuid))
      box.lines = box.lines.filter((line) => !sent.has(line.uuid))
      if (box.lines.length === 0 && boxes.get(threadId) === box) boxes.delete(threadId)
      written(lines)
      for (const line of lines)
        options.broadcast({
          method: 'message.completed',
          params: { documentId, threadId, runId: line.runId ?? '', line }
        })
    }
  }

  /** Tries the thread's lines again in a while, when no run is there to. */
  function later(threadId: string) {
    if (timers.has(threadId) || !boxes.has(threadId)) return
    const timer = setTimeout(() => {
      timers.delete(threadId)
      void flushLater(threadId)
    }, options.laterMs ?? LATER_MS)
    timer.unref()
    timers.set(threadId, timer)
  }

  /** Writes the thread's lines with no run holding its lock; what fails is tried again later. */
  async function flushLater(threadId: string): Promise<void> {
    const documentId = boxes.get(threadId)?.documentId
    if (documentId === undefined || options.running(threadId)) return
    try {
      if (await flush(threadId, undefined)) options.caughtUp(documentId, threadId)
    } catch (error) {
      // A thread deleted meanwhile has no record for them.
      if (error instanceof RPCError && error.code === RPC_ERROR.threadNotFound) drop(threadId)
      options.log(threadId, `lines wait to be shared: ${String(error)}`)
    }
    later(threadId)
  }

  /**
   * Writes the thread's lines in order, one caller at a time; whether all are written. `run` is the
   * run that holds the lock; without it, they are written while no other machine holds it.
   */
  function flush(
    threadId: string,
    run: string | undefined,
    written: (lines: TranscriptLine[]) => void = () => undefined
  ): Promise<boolean> {
    const box = boxes.get(threadId)
    if (!box) return Promise.resolve(true)
    const sending = box.sending.then(() => flushBox(threadId, run, written))
    box.sending = sending.catch(() => undefined)
    return sending
  }

  return {
    drop,
    flush,
    flushLater,
    later,
    has: (threadId: string) => boxes.has(threadId),

    put(documentId: string, threadId: string, lines: readonly TranscriptLine[]) {
      // One the app refuses would hold up all after it, and no later try would change that.
      const taken = lines.filter((line) => v.safeParse(transcriptLineSchema, line).success)
      if (taken.length < lines.length)
        options.log(threadId, `${lines.length - taken.length} lines the record cannot hold`)
      if (taken.length === 0) return
      const box = boxes.get(threadId) ?? { documentId, lines: [], sending: Promise.resolve() }
      for (const line of taken) box.lines.push(line)
      boxes.set(threadId, box)
    },

    /** A tab has the document again: what waited for one goes now. */
    async flushDocument(documentId: string) {
      const waiting = [...boxes].filter(([, box]) => box.documentId === documentId)
      await Promise.all(waiting.map(([id]) => flushLater(id)))
    },

    close() {
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    }
  }
}

export type Outbox = ReturnType<typeof createOutbox>
