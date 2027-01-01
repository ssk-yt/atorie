import * as v from 'valibot'

import type { ToolDef } from '@open-pencil/core/tools'
import type { ThreadRecord } from '@open-pencil/threads/protocol'

import type { EditorStore } from '@/app/editor/active-store'

import { chatThread, threadAgentIdentity } from './documents'
import { setThreadIsland } from './islands'
import { placeThread } from './placing'
import { answerRelayTool, mayUseThreads, RELAY_TOOLS } from './relay'
import type { ThreadsRoom } from './room'

/** The tools a thread's agent uses on threads (03 §1.2), answered here, not by Core. */
export const THREAD_TOOLS: ReadonlySet<string> = new Set([
  'set_thread_summary',
  'place_thread',
  'set_thread_island',
  ...RELAY_TOOLS
])

const summarySchema = v.object({
  summary: v.string(),
  title: v.optional(v.string()),
  state: v.optional(v.picklist(['complete', 'awaitingInput']))
})

const namedThreadsSchema = v.object({ thread_ids: v.optional(v.array(v.string())) })

/** Any agent may move its own thread; one that may not work with other threads moves no other. */
function answerIsland(
  room: ThreadsRoom,
  store: EditorStore,
  record: ThreadRecord,
  args: unknown
): unknown {
  const { thread_ids: ids = [] } = v.parse(namedThreadsSchema, args)
  if (ids.some((id) => id !== record.id) && !mayUseThreads(room, record))
    return { error: `The agent ${record.agentName} may not work with other threads.` }
  return setThreadIsland(room, store, record, args)
}

/**
 * A thread tool called from a thread's MCP session (`chat` is the thread's hex): it acts on that
 * thread in the document's threads. The input was checked against `def` already.
 */
export async function answerThreadTool(
  chat: string,
  def: ToolDef,
  args: unknown
): Promise<unknown> {
  // The thread's own document, in front or in another of this page's tabs.
  const found = chatThread(chat)
  const room = found?.room
  const record = room?.thread(`t_${chat}`)
  if (!found || !room || !record) return { error: 'This thread is not open in OpenPencil.' }
  const parsed = v.safeParse(def.input, args)
  if (!parsed.success) return { error: v.summarize(parsed.issues) }
  if (RELAY_TOOLS.has(def.name)) return answerRelayTool(room, record, def.name, parsed.output)
  if (def.name === 'place_thread') return placeThread(room, found.store, record, parsed.output)
  if (def.name === 'set_thread_island')
    return answerIsland(room, found.store, record, parsed.output)
  const input = v.parse(summarySchema, parsed.output)
  const next: ThreadRecord = {
    ...record,
    summary: input.summary,
    updatedAt: new Date().toISOString()
  }
  if (input.title) next.title = input.title
  if (input.state) next.endState = input.state
  room.putThread(next)
  return { ok: true }
}

/** Comment tools that write under an author's name. */
const AUTHORED_COMMENT_TOOLS = new Set(['add_comment', 'reply_to_comment'])

/**
 * A thread's agent comments under its own name unless it gives one (03 §1.4), so the comment is
 * marked as the agent's (`agent`, which Cloud shows for whom it wrote).
 */
export function withThreadAuthor(
  chat: string,
  toolName: string,
  args: Record<string, unknown>
): Record<string, unknown> {
  if (!AUTHORED_COMMENT_TOOLS.has(toolName) || typeof args.author === 'string') return args
  const agent = threadAgentIdentity(chat)
  return agent ? { ...args, author: agent.name } : args
}

/** The thread a session's chat is, when it is one of the document's threads. */
export function threadOfChat(chat: string | undefined): string | undefined {
  if (!chat) return undefined
  return chatThread(chat)?.threadId
}
