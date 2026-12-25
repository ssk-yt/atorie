import type { MockThread } from '@/app/threads/mock/store'

import { live } from './state'

/** What a thread is doing that its conversation does not show by itself. */
export interface ThreadProgress {
  text: string
  /** Held until something changes, such as memory or a usage limit, rather than at work. */
  waits: boolean
}

/**
 * What the end of the conversation says while a reply is not over (05 §5.6): why a message waits
 * for its turn, that its agent is starting, or that the agent goes on after what it wrote so far.
 * Null where the conversation says it already: a reply with nothing in it yet (考え中), a
 * permission box, or a conversation being summarized.
 */
export function threadProgress(thread: MockThread): ThreadProgress | null {
  if (thread.pendingPermission || thread.state === 'awaitingInput') return null
  const last = thread.lines.at(-1)
  if (last?.compaction === 'running') return null
  if (last?.streaming && !last.text && !last.tools?.length) return null
  if (thread.waiting) return { text: thread.stateDetail, waits: true }
  if (live.starting.has(thread.id)) return { text: '準備中', waits: false }
  // Another machine that went quiet may not be at work at all.
  if (thread.state === 'active' && !thread.runner?.health) return { text: '作業中', waits: false }
  return null
}
