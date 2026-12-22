import { describe, expect, test } from 'bun:test'

import { createScheduler, MAX_PARALLEL, type WaitReason } from '#threads/threads/scheduler'

function line(scheduler: ReturnType<typeof createScheduler>, id: string) {
  const reasons: WaitReason[] = []
  let admitted = false
  const ticket = scheduler.admit(id, (reason) => reasons.push(reason))
  void (async () => {
    try {
      await ticket.admitted
      admitted = true
    } catch {
      // oxlint-ignore-next-line: a cancelled ticket rejects, which these tests expect.
      admitted = false
    }
  })()
  return { reasons, ticket, admitted: () => admitted }
}

const tick = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })

describe('the scheduler', () => {
  test('lets in up to the ceiling, then first come first served', async () => {
    const scheduler = createScheduler({ ceiling: 2, freeMemory: () => Infinity })
    const a = line(scheduler, 'a')
    const b = line(scheduler, 'b')
    const c = line(scheduler, 'c')
    const d = line(scheduler, 'd')
    await tick()
    expect([a.admitted(), b.admitted(), c.admitted(), d.admitted()]).toEqual([
      true,
      true,
      false,
      false
    ])
    expect(c.reasons.at(-1)).toEqual({ kind: 'queue', position: 1 })
    expect(d.reasons.at(-1)).toEqual({ kind: 'queue', position: 2 })
    scheduler.release('a')
    await tick()
    expect(c.admitted()).toBe(true)
    expect(d.reasons.at(-1)).toEqual({ kind: 'queue', position: 1 })
  })

  test('holds runs while memory is short', async () => {
    let free = 0
    const scheduler = createScheduler({ ceiling: 3, freeMemory: () => free, memoryFloor: 100 })
    const a = line(scheduler, 'a')
    await tick()
    expect(a.admitted()).toBe(false)
    expect(a.reasons).toEqual([{ kind: 'memory' }])
    free = 1000
    scheduler.setCeiling(3)
    await tick()
    expect(a.admitted()).toBe(true)
  })

  test('holds runs while a usage limit is spent, until it resets', async () => {
    const now = 1_000_000
    const scheduler = createScheduler({ freeMemory: () => Infinity, now: () => now })
    scheduler.noteLimit({ window: '5h', status: 'rejected', resetsAt: now + 60_000 })
    const a = line(scheduler, 'a')
    await tick()
    expect(a.reasons).toEqual([{ kind: 'rateLimit', until: now + 60_000 }])
    scheduler.noteLimit({ window: '5h', status: 'allowed', utilization: 0.1 })
    await tick()
    expect(a.admitted()).toBe(true)
  })

  test('a spent limit holds only the runs of its own CLI', async () => {
    const scheduler = createScheduler({ freeMemory: () => Infinity, now: () => 0 })
    scheduler.noteLimit({ window: '5h', status: 'rejected', resetsAt: 60_000 }, 'claude')
    const a = line(scheduler, 'a')
    const reasons: unknown[] = []
    await scheduler.admit('b', (reason) => reasons.push(reason), 'codex').admitted
    expect(reasons).toEqual([])
    expect(a.admitted()).toBe(false)
  })

  test('a cancelled run leaves the line and the rest move up', async () => {
    const scheduler = createScheduler({ ceiling: 1, freeMemory: () => Infinity })
    line(scheduler, 'a')
    const b = line(scheduler, 'b')
    const c = line(scheduler, 'c')
    b.ticket.cancel()
    await tick()
    expect(c.reasons.at(-1)).toEqual({ kind: 'queue', position: 1 })
    expect(scheduler.ceiling).toBe(1)
    scheduler.setCeiling(99)
    expect(scheduler.ceiling).toBe(MAX_PARALLEL)
  })
})
