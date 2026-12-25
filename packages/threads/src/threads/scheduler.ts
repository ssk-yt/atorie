import type { CLIName } from '#threads/protocol/schema'
import type { RateLimitReport } from '#threads/runners/types'

import { availableMemory } from './memory'

/** How many threads may run at once until the person says otherwise (C-07), and the most. */
export const DEFAULT_MAX_PARALLEL = 3
export const MAX_PARALLEL = 10
/** Below this much free memory a new run waits, even under the ceiling (02 §2.2). */
export const MEMORY_FLOOR_BYTES = 512 * 1024 * 1024
/** How often a waiting run looks again at memory and usage limits. */
const RECHECK_MS = 5000

/** Why a run waits: the ceiling is full, memory is short, or a usage limit is spent. */
export type WaitReason =
  | { kind: 'queue'; position: number }
  | { kind: 'memory' }
  | { kind: 'rateLimit'; until: number }

interface Waiting {
  threadId: string
  /** The CLI it runs on, whose usage limits hold it. */
  cli: CLIName
  admit(): void
  changed(reason: WaitReason): void
}

/**
 * Decides when a run may start (02 §2.2, the scheduler): at most `ceiling` run at once, first come
 * first served; a run also waits while free memory is low or while a usage limit is spent until it
 * resets: its own CLI's, which holds nobody on another. Each waiting run hears why it waits whenever that changes.
 */
export function createScheduler(options: {
  ceiling?: number
  freeMemory?: () => number
  memoryFloor?: number
  now?: () => number
}) {
  let ceiling = options.ceiling ?? DEFAULT_MAX_PARALLEL
  const freeMemory = options.freeMemory ?? availableMemory
  const memoryFloor = options.memoryFloor ?? MEMORY_FLOOR_BYTES
  const now = options.now ?? Date.now
  const running = new Set<string>()
  const waiting: Waiting[] = []
  const limits = new Map<string, { cli: CLIName; report: RateLimitReport }>()
  let timer: ReturnType<typeof setTimeout> | null = null
  const told = new Map<string, string>()

  /** When the CLI may run again: its spent limit that resets last, if any is spent now. */
  function spentUntil(cli: CLIName): number | null {
    let until: number | null = null
    for (const { cli: of, report: limit } of limits.values()) {
      if (of !== cli || limit.status !== 'rejected' || !limit.resetsAt || limit.resetsAt <= now())
        continue
      until = Math.max(until ?? 0, limit.resetsAt)
    }
    return until
  }

  function tell(entry: Waiting, reason: WaitReason) {
    const key = JSON.stringify(reason)
    if (told.get(entry.threadId) === key) return
    told.set(entry.threadId, key)
    entry.changed(reason)
  }

  /** Lets in whoever may start now, and tells the rest why they wait. */
  function pump() {
    if (timer) clearTimeout(timer)
    timer = null
    const memoryShort = freeMemory() < memoryFloor
    const room = memoryShort ? 0 : Math.max(0, ceiling - running.size)
    for (const next of waiting.filter((entry) => spentUntil(entry.cli) === null).slice(0, room)) {
      waiting.splice(waiting.indexOf(next), 1)
      running.add(next.threadId)
      told.delete(next.threadId)
      next.admit()
    }
    waiting.forEach((entry, index) => {
      const until = spentUntil(entry.cli)
      if (until !== null) tell(entry, { kind: 'rateLimit', until })
      else if (memoryShort && running.size < ceiling) tell(entry, { kind: 'memory' })
      else tell(entry, { kind: 'queue', position: index + 1 })
    })
    // Memory and limits change on their own; look again while anyone waits on them.
    const spent = waiting.some((entry) => spentUntil(entry.cli) !== null)
    if (spent || (memoryShort && waiting.length > 0)) timer = setTimeout(pump, RECHECK_MS)
  }

  return {
    /**
     * Waits for the thread's turn to start. `changed` hears why it waits, if it does; the promise
     * settles when it may start, and `cancel` takes it out of the line.
     */
    admit(threadId: string, changed: (reason: WaitReason) => void, cli: CLIName = 'claude') {
      const ticket = Promise.withResolvers<undefined>()
      const entry: Waiting = {
        threadId,
        cli,
        admit: () => ticket.resolve(undefined),
        changed
      }
      waiting.push(entry)
      const cancel = () => {
        const index = waiting.indexOf(entry)
        if (index === -1) return
        waiting.splice(index, 1)
        told.delete(threadId)
        ticket.reject(new Error('cancelled'))
        pump()
      }
      pump()
      return { admitted: ticket.promise, cancel }
    },

    /** A run ended: the next in line may start. */
    release(threadId: string) {
      running.delete(threadId)
      pump()
    },

    /** A usage limit the CLI reported; a spent one holds its new runs until it resets. */
    noteLimit(report: RateLimitReport, cli: CLIName = 'claude') {
      limits.set(`${cli} ${report.window}`, { cli, report })
      pump()
    },

    /** The limits as last reported, for a tab that opens later. */
    limits: () => [...limits.values()],

    setCeiling(next: number) {
      ceiling = Math.min(MAX_PARALLEL, Math.max(1, Math.round(next)))
      pump()
    },

    get ceiling() {
      return ceiling
    },
    get running() {
      return running.size
    }
  }
}

export type Scheduler = ReturnType<typeof createScheduler>

/** The state reason a waiting run shows (`thread.state` while `pending`); the app words it. */
export function waitReason(reason: WaitReason): string {
  if (reason.kind === 'queue') return `waiting: queue ${reason.position}`
  if (reason.kind === 'memory') return 'waiting: memory'
  return `waiting: rateLimit ${new Date(reason.until).toISOString()}`
}

/** Messages for threads running now, each sent as its thread's run ends (`mode: 'queue'`). */
export function createMessageQueue() {
  const waiting = new Map<string, (() => void)[]>()
  return {
    add(threadId: string, send: () => void) {
      waiting.set(threadId, [...(waiting.get(threadId) ?? []), send])
    },
    /** The oldest message waiting for the thread, taken out of the line. */
    next(threadId: string): (() => void) | undefined {
      const line = waiting.get(threadId)
      const send = line?.shift()
      if (line?.length === 0) waiting.delete(threadId)
      return send
    },
    /** Drops every message waiting, as stopping all runs does (fork, `threads.interruptAll`). */
    clear() {
      waiting.clear()
    }
  }
}
