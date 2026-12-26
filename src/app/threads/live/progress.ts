import type { MockLine, MockThread } from '@/app/threads/mock/store'

import { live } from './state'

/** A reply on its way with nothing to show yet. */
export function isEmptyReply(line: MockLine): boolean {
  return line.role === 'assistant' && !!line.streaming && !line.text && !line.tools?.length
}

/** How long a run has gone on, as `0:07` or `12:34`. */
export function elapsedLabel(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

/** What a thread is doing that its conversation does not show by itself. */
export interface ThreadProgress {
  text: string
  /** Held until something changes, such as memory or a usage limit, rather than at work. */
  waits: boolean
  /** Nothing of the reply shows yet: the agent has the message and has not answered. */
  thinks?: boolean
  /** When its run started (ms), if this page has heard. */
  since?: number
}

/**
 * What stays above the composer while a reply is not over (05 §5.6), wherever the conversation is
 * scrolled: why a message waits for its turn, that its agent is starting, thinking, or at work.
 * Null when nothing goes on, or where something else says it: a permission box, or a conversation
 * being summarized.
 */
export function threadProgress(thread: MockThread): ThreadProgress | null {
  if (thread.pendingPermission || thread.state === 'awaitingInput') return null
  const last = thread.lines.at(-1)
  if (last?.compaction === 'running') return null
  if (thread.waiting) return { text: thread.stateDetail, waits: true }
  if (live.starting.has(thread.id)) return { text: '準備中', waits: false }
  const since = live.runs.get(thread.id)?.startedAt
  if (last && isEmptyReply(last)) return { text: '考え中', waits: false, thinks: true, since }
  // Another machine that went quiet may not be at work at all.
  if (thread.state === 'active' && !thread.runner?.health)
    return { text: '作業中', waits: false, since }
  return null
}
