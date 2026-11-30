import type { MockThread } from '@/app/threads/mock/store'
import { AGENTS } from '@/app/threads/mock/store'

import { unsentThreads } from './unsent'

/*
 * A thread's agent, chosen in its window's header before its first message (fork, 05 §4.4): the
 * thread then starts with that agent. Once sent, a thread keeps its agent; another one joins the
 * work when a message names it with @.
 */

/** Whether the thread is still only on this device, waiting for its first message. */
export function waitsForFirstMessage(thread: MockThread): boolean {
  return unsentThreads.has(thread.id)
}

/** Starts `thread` with the agent named `name`, while it waits for its first message. */
export function chooseThreadAgent(thread: MockThread, name: string): void {
  if (!waitsForFirstMessage(thread) || !Object.hasOwn(AGENTS, name)) return
  thread.agent = AGENTS[name]
}
