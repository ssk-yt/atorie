import { describe, expect, test } from 'bun:test'

import { AppClosedError } from '#threads/protocol/errors'
import { RUNNER_LOST } from '#threads/protocol/locks'
import type { ThreadNotification } from '#threads/protocol/schema'
import { scriptedRunner, type Script } from '#threads/runners/scripted'
import { openStore } from '#threads/store/db'
import {
  createThreadService,
  type DocumentChannel,
  type ThreadServiceOptions
} from '#threads/threads/service'

import { AGENT, DOC, fakeApp, ID } from './harness'

/*
 * Two machines' Companions on one document's threads (03 §2.7, 07 §10 7-9, 7-10): one in-memory
 * app stands for the threads room both reach, synced at once.
 */

type App = ReturnType<typeof fakeApp>

function machine(
  app: App,
  who: { peer: string; user: string },
  script: Script,
  extra: Partial<ThreadServiceOptions> = {}
) {
  const notifications: ThreadNotification[] = []
  const service = createThreadService({
    runner: scriptedRunner(script, { stepMs: 5 }),
    channel: (documentId) => (documentId === DOC ? app.channel : null),
    broadcast: (notification) => notifications.push(notification),
    workRoot: '/tmp/atorie-threads-test',
    mcp: null,
    peer: who,
    readOnlyTools: async () => new Set(['get_selection']),
    grace: { visible: 0, hidden: 0, closed: 0 },
    takeoverAfterMs: 5_000,
    lockSettleMs: 5,
    ...extra
  })
  return { service, notifications }
}

const A = { peer: 'pa', user: 'sskyt' }
const B = { peer: 'pb', user: 'mika' }

async function until(check: () => boolean) {
  for (let tries = 0; !check(); tries++) {
    if (tries > 400) throw new Error('timed out')
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 5)
    })
  }
}

const ended = (notifications: ThreadNotification[]) =>
  notifications.some((n) => n.method === 'run.ended')

function start(service: ReturnType<typeof machine>['service'], text = 'go') {
  return service.create({
    documentId: DOC,
    id: ID,
    agent: AGENT.id,
    anchors: [],
    origin: { kind: 'user', by: 'sskyt' },
    title: 'Button',
    author: 'sskyt',
    firstMessage: { text }
  })
}

const send = (service: ReturnType<typeof machine>['service'], author: string, text: string) =>
  service.send({ documentId: DOC, id: ID, author, message: { text } })

describe('a thread two machines reach', () => {
  test('one runs it at a time, and the other continues it once the run ends', async () => {
    const app = fakeApp()
    const slow: Script = () => [{ say: 'one two three four five six seven eight' }]
    const a = machine(app, A, slow)
    const b = machine(app, B, slow)
    await start(a.service)
    await until(() => app.threads.get(ID)?.runner?.peer === A.peer)

    expect(send(b.service, 'mika', 'mine now')).rejects.toMatchObject({ code: -32006 })

    await until(() => ended(a.notifications) && !app.threads.get(ID)?.runner)
    await send(b.service, 'mika', 'mine now')
    await until(() => app.threads.get(ID)?.runner?.peer === B.peer)
    await until(() => ended(b.notifications) && !app.threads.get(ID)?.runner)
    const authors = (app.lines.get(ID) ?? []).flatMap((line) => (line.author ? [line.author] : []))
    expect(authors).toEqual(['sskyt', 'mika'])
    expect(app.threads.get(ID)?.state).toBe('complete')
  })

  test('a run asked from another page of the same machine is still its own', async () => {
    const app = fakeApp()
    const a = machine(app, A, () => [{ say: 'done' }], {
      ownsPeer: (peer) => peer === A.peer || peer === 'pa-reloaded'
    })
    await start(a.service)
    await until(() => ended(a.notifications) && !app.threads.get(ID)?.runner)
    await a.service.send(
      { documentId: DOC, id: ID, author: 'sskyt', message: { text: 'again' } },
      { peer: 'pa-reloaded', user: 'sskyt' }
    )
    await until(() => app.threads.get(ID)?.runner?.peer === 'pa-reloaded')
  })

  test('refuses someone who may only view the document', () => {
    const a = machine(fakeApp(), A, () => [{ say: 'done' }])
    expect(
      a.service.send({
        documentId: DOC,
        id: ID,
        author: 'sskyt',
        message: { text: 'hi' },
        permission: 'view'
      })
    ).rejects.toMatchObject({ code: -32012 })
  })
})

describe('taking a thread over (03 §2.7)', () => {
  /** A's run: a long reply, then a tool call and a last word, long enough to take it over. */
  const longRun: Script = () => [
    { say: 'Working on it, this takes a while to write out in full, word by word, slowly.' },
    { tool: 'set_fill', input: { id: '1:2' } },
    { say: 'Done after all.' }
  ]

  test('is refused while the runner answers, and too early after', async () => {
    const app = fakeApp()
    const a = machine(app, A, () => [{ say: 'one two three four five six seven eight nine ten' }])
    const b = machine(app, B, () => [{ say: 'ok' }])
    await start(a.service)
    await until(() => !!app.threads.get(ID)?.runner)
    const expected = app.threads.get(ID)?.runner
    if (!expected) throw new Error('no runner')

    app.silence.set(A.peer, 1_000)
    expect(b.service.takeover({ documentId: DOC, id: ID, expected })).rejects.toMatchObject({
      code: -32008,
      data: { reason: 'runner_alive' }
    })
    app.silence.set(A.peer, 60_000)
    const late = machine(app, B, () => [], { takeoverAfterMs: 5 * 60_000 })
    expect(late.service.takeover({ documentId: DOC, id: ID, expected })).rejects.toMatchObject({
      code: -32008,
      data: { reason: 'too_early' }
    })
    await a.service.interrupt(ID)
  })

  test('moves the lock to a machine whose runner went silent, and the old run stops', async () => {
    const app = fakeApp()
    const a = machine(app, A, longRun)
    const b = machine(app, B, () => [{ say: 'Picked it up.' }])
    await start(a.service)
    await until(() => !!app.threads.get(ID)?.runner)
    const expected = app.threads.get(ID)?.runner
    if (!expected) throw new Error('no runner')

    // A's machine went quiet: B takes the thread before A's run reaches its tool call.
    app.silence.set(A.peer, 6_000)
    await b.service.takeover({ documentId: DOC, id: ID, expected })
    const taken = app.threads.get(ID)
    expect(taken?.runner?.peer).toBe(B.peer)
    expect(taken?.state).toBe('error')
    expect(taken?.stateReason).toBe(RUNNER_LOST)

    // A comes back: it finds the lock gone, stops, and writes nothing more.
    await until(() => ended(a.notifications))
    const lost = a.notifications.find((n) => n.method === 'thread.lockLost')
    expect(lost?.params).toMatchObject({ threadId: ID, by: { peer: B.peer, user: B.user } })
    const linesBefore = app.lines.get(ID)?.length ?? 0
    expect(app.threads.get(ID)?.runner?.peer).toBe(B.peer)
    expect((app.lines.get(ID) ?? []).some((line) => line.raw.includes('Done after all.'))).toBe(
      false
    )

    // B goes on from what was written.
    await send(b.service, 'mika', 'carry on')
    await until(() => ended(b.notifications) && !app.threads.get(ID)?.runner)
    expect(app.lines.get(ID)?.length ?? 0).toBeGreaterThan(linesBefore)
    expect(app.threads.get(ID)?.state).toBe('complete')
  })

  test('is refused when another machine took it at the same moment', async () => {
    const app = fakeApp()
    const a = machine(app, A, longRun)
    await start(a.service)
    await until(() => !!app.threads.get(ID)?.runner)
    const expected = app.threads.get(ID)?.runner
    if (!expected) throw new Error('no runner')
    app.silence.set(A.peer, 6_000)
    // Whoever writes the lock last while B waits for the room to settle wins it.
    const racing: DocumentChannel = {
      async request(method, params) {
        const answer = await app.channel.request(method, params)
        const record = app.threads.get(ID)
        if (method === 'data.thread.patch' && record?.runner?.peer === B.peer)
          app.threads.set(ID, { ...record, runner: { peer: 'pc', user: 'yuki', since: 'now' } })
        return answer
      }
    }
    const b = machine(app, B, () => [], { channel: () => racing })
    expect(b.service.takeover({ documentId: DOC, id: ID, expected })).rejects.toMatchObject({
      code: -32008,
      data: { reason: 'lost_race' }
    })
    await a.service.interrupt(ID)
  })
})

describe('a run whose tab goes away (03 §2.1)', () => {
  test('goes on through the tab that has the document next', async () => {
    const app = fakeApp()
    let tab: DocumentChannel | null = app.channel
    const reloaded = Promise.withResolvers<DocumentChannel>()
    const closing: DocumentChannel = {
      async request() {
        // The page reloads: its socket closes with this request unanswered.
        tab = null
        setTimeout(() => reloaded.resolve(app.channel), 20)
        throw new AppClosedError()
      }
    }
    let asked = 0
    const flaky: DocumentChannel = {
      request(method, params) {
        asked += 1
        // The first lines go out as the page reloads.
        return method === 'data.lines.append' && asked < 20
          ? closing.request(method, params)
          : app.channel.request(method, params)
      }
    }
    tab = flaky
    const a = machine(app, A, () => [{ say: 'still here' }], {
      channel: () => tab,
      awaitChannel: () => reloaded.promise
    })
    await start(a.service)
    await until(() => ended(a.notifications))
    expect(app.threads.get(ID)?.state).toBe('complete')
    expect(app.lines.get(ID)?.at(0)?.author).toBe('sskyt')
  })

  test('stops when no tab comes back, and lets the lock go once one does', async () => {
    const app = fakeApp()
    let tab: DocumentChannel | null = app.channel
    const never = Promise.withResolvers<DocumentChannel>()
    // What waits for a tab hears it gone with the rest; nothing else listens.
    never.promise.catch(() => undefined)
    const a = machine(app, A, () => [{ say: 'one two three four five six seven eight nine ten' }], {
      channel: () => tab,
      awaitChannel: () => never.promise
    })
    await start(a.service)
    await until(() => !!app.threads.get(ID)?.runner && !!app.lines.get(ID)?.length)
    tab = null
    a.service.appGone(DOC)
    never.reject(new Error('gone'))
    await until(() => ended(a.notifications))
    const lost = a.notifications.find((n) => n.method === 'thread.lockLost')
    expect(lost?.params).toMatchObject({ threadId: ID, by: null })
    expect(app.threads.get(ID)?.runner?.peer).toBe(A.peer)

    tab = app.channel
    await a.service.tabReturned(DOC)
    expect(app.threads.get(ID)?.runner).toBeUndefined()
    expect(app.threads.get(ID)?.state).toBe('error')
    expect(app.threads.get(ID)?.stateReason).toBe(RUNNER_LOST)
  })
})

describe('a run whose Companion stopped with it, as the app closes or updates', () => {
  const long: Script = () => [{ say: 'one two three four five six seven eight nine ten' }]

  /** A run left at work by a Companion that is gone, its lock in the thread, its note in `store`. */
  async function leftBehind() {
    const app = fakeApp()
    const store = openStore(':memory:')
    const dead = Promise.withResolvers<DocumentChannel>()
    let tab: DocumentChannel | null = app.channel
    const a = machine(app, A, long, {
      store,
      channel: () => tab,
      awaitChannel: () => dead.promise
    })
    await start(a.service)
    await until(() => !!app.threads.get(ID)?.runner && !!app.lines.get(ID)?.length)
    tab = null
    return { app, store }
  }

  test('lets its lock go as soon as the next one has the document, for the thread to go on', async () => {
    const { app, store } = await leftBehind()
    // The app opened again: another page, and a Companion that remembers only what is on disk.
    const reopened = { peer: 'pa-again', user: 'sskyt' }
    const next = machine(app, reopened, () => [{ say: 'going on' }], { store })
    expect(send(next.service, 'sskyt', 'go on')).rejects.toMatchObject({ code: -32006 })
    await next.service.tabReturned(DOC)
    expect(app.threads.get(ID)?.runner).toBeUndefined()
    expect(app.threads.get(ID)?.stateReason).toBe(RUNNER_LOST)
    expect(store.unsettled.list()).toEqual([])
    await send(next.service, 'sskyt', 'go on')
    await until(() => ended(next.notifications) && app.threads.get(ID)?.state === 'complete')
    expect(store.unsettled.list()).toEqual([])
  })

  test('is looked at again when the thread could not be read the first time', async () => {
    const { app, store } = await leftBehind()
    const record = app.threads.get(ID)
    if (!record) throw new Error('no record')
    const next = machine(app, A, long, { store })
    // The document opened before its threads came from the room.
    app.threads.delete(ID)
    await next.service.tabReturned(DOC)
    expect(store.unsettled.list()).toHaveLength(1)
    app.threads.set(ID, record)
    await next.service.tabReturned(DOC)
    expect(app.threads.get(ID)?.runner).toBeUndefined()
    expect(store.unsettled.list()).toEqual([])
  })

  test('leaves the lock another machine took since, and what a run that ended wrote', async () => {
    const { app, store } = await leftBehind()
    const record = app.threads.get(ID)
    if (!record) throw new Error('no record')
    const { runner: _gone, ...rest } = record
    const taken = { ...B, run: 'r_99999999', since: '2026-12-31T00:00:00.000Z' }
    app.threads.set(ID, { ...rest, runner: taken })
    const wrote = app.lines.get(ID)?.length
    await machine(app, A, long, { store }).service.tabReturned(DOC)
    expect(app.threads.get(ID)?.runner).toEqual(taken)
    expect(app.lines.get(ID)?.length).toBe(wrote)
    expect(store.unsettled.list()).toEqual([])
  })
})

describe('a run whose machine was away (03 §2.1, §2.7)', () => {
  const slowLines: Script = () => [
    { say: 'one two three four five six seven eight nine ten eleven twelve' },
    { say: 'And a last word.' }
  ]

  test('stops writing once its lock is gone, even when no one holds it now', async () => {
    const app = fakeApp()
    const a = machine(app, A, slowLines)
    await start(a.service)
    await until(() => (app.lines.get(ID)?.length ?? 0) >= 1)
    const runId = app.threads.get(ID)?.runner?.run
    if (!runId) throw new Error('no run')
    // Another machine took it over and its own run has ended since: the lock is no one's.
    const record = app.threads.get(ID)
    if (!record) throw new Error('no record')
    const { runner: _gone, ...rest } = record
    app.threads.set(ID, { ...rest, state: 'complete', takenOver: { run: runId } })

    await until(() => ended(a.notifications))
    expect(a.notifications.some((n) => n.method === 'thread.lockLost')).toBe(true)
    expect(app.threads.get(ID)?.state).toBe('complete')
    expect(app.threads.get(ID)?.runner).toBeUndefined()
    expect((app.lines.get(ID) ?? []).some((line) => line.raw.includes('a last word'))).toBe(false)
  })

  test('drops what it wrote after the last line the taker had, keeping the message', async () => {
    const app = fakeApp()
    const a = machine(app, A, slowLines)
    await start(a.service, 'count')
    await until(() => (app.lines.get(ID)?.length ?? 0) >= 1)
    const seen = app.lines.get(ID) ?? []
    const runId = app.threads.get(ID)?.runner?.run
    const after = seen.at(-1)?.uuid
    if (!runId || !after) throw new Error('no run')
    // What A wrote while out of touch, merged in after B took the thread over at `after`.
    const unseen = {
      ...seen[0],
      uuid: crypto.randomUUID(),
      author: undefined,
      type: 'assistant' as const
    }
    app.lines.set(ID, [...seen, unseen])
    const record = app.threads.get(ID)
    if (!record) throw new Error('no record')
    app.threads.set(ID, {
      ...record,
      runner: { ...B, since: new Date().toISOString() },
      takenOver: { run: runId, after }
    })

    await until(() => ended(a.notifications))
    await until(() => !(app.lines.get(ID) ?? []).some((line) => line.uuid === unseen.uuid))
    const kept = app.lines.get(ID) ?? []
    expect(kept.map((line) => line.uuid)).toEqual(seen.map((line) => line.uuid))
    expect(kept.find((line) => line.author === 'sskyt')?.notice).toBeUndefined()
    expect(app.threads.get(ID)?.runner?.peer).toBe(B.peer)
  })

  test('waits while its tab is out of step, then finds the thread taken and stops', async () => {
    const app = fakeApp()
    let away = false
    const back = Promise.withResolvers<DocumentChannel>()
    const a = machine(app, A, slowLines, {
      channel: () => (away ? null : app.channel),
      outOfStep: () => {
        away = true
      },
      awaitChannel: () => back.promise
    })
    await start(a.service)
    await until(() => (app.lines.get(ID)?.length ?? 0) >= 1)
    const before = app.lines.get(ID)?.length ?? 0
    app.step.out = true
    await until(() => away)
    // Meanwhile another machine takes the thread; then the tab is back in step.
    const record = app.threads.get(ID)
    if (!record) throw new Error('no record')
    app.threads.set(ID, { ...record, runner: { ...B, since: new Date().toISOString() } })
    app.step.out = false
    away = false
    back.resolve(app.channel)

    await until(() => ended(a.notifications))
    expect(a.notifications.find((n) => n.method === 'thread.lockLost')?.params).toMatchObject({
      by: { peer: B.peer }
    })
    expect(app.lines.get(ID)?.length).toBe(before)
    expect(app.threads.get(ID)?.runner?.peer).toBe(B.peer)
  })

  test("keeps the person's message when the run stops before the CLI wrote it", async () => {
    const app = fakeApp()
    let tab: DocumentChannel | null = app.channel
    const never = Promise.withResolvers<DocumentChannel>()
    never.promise.catch(() => undefined)
    const a = machine(app, A, slowLines, {
      // The CLI takes its time to start, as Claude Code does: nothing of the turn is written yet.
      runner: scriptedRunner(slowLines, { stepMs: 5, startMs: 300 }),
      channel: () => tab,
      awaitChannel: () => never.promise
    })
    await start(a.service, 'make the button blue')
    await until(() => !!app.threads.get(ID)?.runner?.run)
    tab = null
    a.service.appGone(DOC)
    never.reject(new Error('gone'))
    await until(() => ended(a.notifications))
    expect(app.lines.get(ID) ?? []).toEqual([])

    tab = app.channel
    await a.service.tabReturned(DOC)
    const kept = app.lines.get(ID) ?? []
    expect(kept).toHaveLength(1)
    expect(kept[0]).toMatchObject({
      author: 'sskyt',
      notice: { kind: 'unanswered' },
      attachments: { text: 'make the button blue' }
    })
    expect(app.threads.get(ID)?.runner).toBeUndefined()
    expect(app.threads.get(ID)?.stateReason).toBe(RUNNER_LOST)
  })
})
