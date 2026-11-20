import { reactive } from 'vue'

import { randomHex } from '@open-pencil/std/random'

/** Threads started here and not yet sent: they live only on this machine (05 §3.6). */
export const unsentThreads = reactive(new Set<string>())

/** A new thread's ID in the form the threads keep (04: `t_<16 hex>`). */
export function newThreadId(): string {
  return `t_${randomHex(8)}`
}

export function markUnsent(threadId: string) {
  unsentThreads.add(threadId)
}
