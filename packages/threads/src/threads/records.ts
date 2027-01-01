import { AppClosedError, AppSilentError, RPC_ERROR, RPCError } from '#threads/protocol/errors'
import {
  agentDefSchema,
  threadRecordSchema,
  type ThreadClearable,
  type ThreadNotification,
  type ThreadPatch,
  type ThreadRecord
} from '#threads/protocol/schema'
import * as v from 'valibot'

import type { DocumentChannel } from './context'

/** How often a request goes again after the tab that had it left without answering. */
const MAX_RESENDS = 5
/** How often one goes again to a tab that did not answer in time; each asks for the whole time. */
const MAX_SILENT = 2

/** What a write removes, and the run it is written for (`run`: only while it holds the lock). */
export type WriteOptions = { clear?: ThreadClearable[]; run?: string }

/**
 * The shared thread data as the Companion reaches it: through the tab that writes a document's
 * data (03 §2.5 `data.*`). A state change also goes to every tab at once (`thread.state`).
 */
export function createRecords(options: {
  channel(documentId: string): DocumentChannel | null
  broadcast(notification: ThreadNotification): void
  /** A tab with the document open, once one is; without it, a write with no tab fails at once. */
  awaitChannel?(documentId: string): Promise<DocumentChannel>
  /** The document's tab said its threads are not in step with the room (`-32014`). */
  outOfStep?(documentId: string): void
  /** Whether a tab has the document open but is out of step now, as for a moment after a sleep. */
  catchingUp?: (documentId: string) => boolean
}) {
  const noTab = () => new RPCError(RPC_ERROR.badState, 'No tab has this document open')

  /**
   * The document's data for a request someone waits on: refused at once when no tab has the
   * document open, while one only out of step for a moment is waited for (fork).
   */
  function channelOf(documentId: string): DocumentChannel {
    if (!options.channel(documentId) && !options.catchingUp?.(documentId)) throw noTab()
    return followingChannel(documentId)
  }

  /**
   * The document's data through whichever tab has it open when asked (03 §2.1): a run outlives
   * the tab it started from, as when that tab reloads, or a phone is locked and opened again. A
   * request a closing tab never answered goes to the next, a few times at most, and one a tab out of step with the room refused waits until it is
   * back in step, then goes again, as it carries what it may write (`run`).
   */
  function followingChannel(documentId: string): DocumentChannel {
    const current = async () => {
      const channel = options.channel(documentId)
      if (channel) return channel
      if (!options.awaitChannel) throw noTab()
      return options.awaitChannel(documentId)
    }
    return {
      async request(method, params) {
        let resent = 0
        let silent = 0
        for (;;) {
          try {
            return await (await current()).request(method, params)
          } catch (error) {
            const stepped = error instanceof RPCError && error.code === RPC_ERROR.outOfStep
            if (stepped && options.outOfStep) options.outOfStep(documentId)
            else if (error instanceof AppClosedError && resent < MAX_RESENDS) resent += 1
            // What the app writes for these is the same done twice.
            else if (error instanceof AppSilentError && silent < MAX_SILENT) silent += 1
            else throw error
          }
        }
      }
    }
  }

  async function readThread(channel: DocumentChannel, documentId: string, id: string) {
    const answer = await channel.request('data.thread.read', { documentId, id })
    const parsed = v.safeParse(v.object({ record: v.nullable(threadRecordSchema) }), answer)
    if (!parsed.success || !parsed.output.record)
      throw new RPCError(RPC_ERROR.threadNotFound, `No thread ${id}`)
    return parsed.output.record
  }

  async function readAgent(channel: DocumentChannel, documentId: string, id: string) {
    const answer = await channel.request('data.agent.get', { documentId, id })
    const parsed = v.safeParse(v.object({ agent: v.nullable(agentDefSchema) }), answer)
    if (!parsed.success || !parsed.output.agent)
      throw new RPCError(RPC_ERROR.agentMissing, `No agent ${id}`)
    return parsed.output.agent
  }

  /**
   * Sets `values` and removes `clear`. With `run`, only while that run holds the thread's lock:
   * the app refuses it otherwise (`-32006`), deciding on the room as it is when it writes.
   */
  async function patch(
    channel: DocumentChannel,
    documentId: string,
    id: string,
    values: ThreadPatch,
    { clear = [], run }: WriteOptions = {}
  ) {
    const patched: ThreadPatch = { ...values, updatedAt: new Date().toISOString() }
    await channel.request('data.thread.patch', { documentId, id, patch: patched, clear, run })
  }

  function setState(
    channel: DocumentChannel,
    documentId: string,
    threadId: string,
    state: ThreadRecord['state'],
    reason?: string,
    { clear = [], run }: WriteOptions = {}
  ) {
    options.broadcast({ method: 'thread.state', params: { documentId, threadId, state, reason } })
    if (reason)
      return patch(channel, documentId, threadId, { state, stateReason: reason }, { clear, run })
    return patch(
      channel,
      documentId,
      threadId,
      { state },
      { clear: [...clear, 'stateReason'], run }
    )
  }

  return { channelOf, followingChannel, readThread, readAgent, patch, setState }
}

export type Records = ReturnType<typeof createRecords>
