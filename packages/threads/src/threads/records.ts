import { RPC_ERROR, RPCError } from '#threads/protocol/errors'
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

/**
 * The shared thread data as the Companion reaches it: through the tab that writes a document's
 * data (03 §2.5 `data.*`). A state change also goes to every tab at once (`thread.state`).
 */
export function createRecords(options: {
  channel(documentId: string): DocumentChannel | null
  broadcast(notification: ThreadNotification): void
}) {
  function channelOf(documentId: string): DocumentChannel {
    const channel = options.channel(documentId)
    if (!channel) throw new RPCError(RPC_ERROR.badState, 'No tab has this document open')
    return channel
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

  async function patch(
    channel: DocumentChannel,
    documentId: string,
    id: string,
    values: ThreadPatch,
    clear: ThreadClearable[] = []
  ) {
    const patched: ThreadPatch = { ...values, updatedAt: new Date().toISOString() }
    await channel.request('data.thread.patch', { documentId, id, patch: patched, clear })
  }

  function setState(
    channel: DocumentChannel,
    documentId: string,
    threadId: string,
    state: ThreadRecord['state'],
    reason?: string
  ) {
    options.broadcast({ method: 'thread.state', params: { documentId, threadId, state, reason } })
    if (reason) return patch(channel, documentId, threadId, { state, stateReason: reason })
    return patch(channel, documentId, threadId, { state }, ['stateReason'])
  }

  return { channelOf, readThread, readAgent, patch, setState }
}

export type Records = ReturnType<typeof createRecords>
