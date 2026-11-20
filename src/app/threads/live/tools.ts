import * as v from 'valibot'

import type { ToolDef } from '@open-pencil/core/tools'
import type { ThreadRecord } from '@open-pencil/threads/protocol'

import { liveRoom } from './session'

/** The tools a thread's agent uses on its own thread (03 §1.2), answered here, not by Core. */
export const THREAD_TOOLS = new Set(['set_thread_summary'])

const summarySchema = v.object({
  summary: v.string(),
  title: v.optional(v.string()),
  state: v.optional(v.picklist(['complete', 'awaitingInput']))
})

/**
 * A thread tool called from a thread's MCP session (`chat` is the thread's hex): it acts on that
 * thread in the document's threads. The input was checked against `def` already.
 */
export function answerThreadTool(chat: string, def: ToolDef, args: unknown): unknown {
  const room = liveRoom()
  const record = room?.thread(`t_${chat}`)
  if (!room || !record) return { error: 'This thread is not open in OpenPencil.' }
  const parsed = v.safeParse(def.input, args)
  if (!parsed.success) return { error: v.summarize(parsed.issues) }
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
