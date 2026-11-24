import { describe, expect, test } from 'bun:test'

import type { RunSettings } from '#threads/protocol/schema'
import { echoScript } from '#threads/runners/echo-script'
import type { Script } from '#threads/runners/scripted'
import { openStore } from '#threads/store/db'

import { AGENT, DOC, ID, settle, setup } from './harness'

const thread = (n: number) => `t_${String(n).padStart(16, '0')}`

function startThread(service: ReturnType<typeof setup>['service'], id: string, text = 'go') {
  return service.create({
    documentId: DOC,
    id,
    agent: AGENT.id,
    anchors: [],
    origin: { kind: 'user', by: 'sskyt' },
    title: id,
    author: 'sskyt',
    firstMessage: { text }
  })
}

async function until(check: () => boolean) {
  while (!check())
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 2)
    })
}

describe('several threads', () => {
  test('a run over the ceiling waits its turn, and starts when one ends', async () => {
    // Each run holds on a permission box until it is answered, so three stay running.
    const { notifications, service } = setup(() => [
      { tool: 'mcp__openpencil__eval', input: { code: '1' } },
      { say: 'done' }
    ])
    for (const n of [1, 2, 3, 4]) await startThread(service, thread(n))
    await until(() => notifications.filter((n) => n.method === 'permission.request').length === 3)
    const waiting = notifications.find(
      (n) => n.method === 'thread.state' && n.params.threadId === thread(4)
    )
    expect(waiting?.method === 'thread.state' && waiting.params).toMatchObject({
      state: 'pending',
      reason: 'waiting: queue 1'
    })
    expect(service.scheduler.running).toBe(3)

    // Allow the first; once it ends, the fourth starts and asks too.
    const first = notifications.find(
      (n) => n.method === 'permission.request' && n.params.threadId === thread(1)
    )
    if (first?.method !== 'permission.request') throw new Error('no request')
    service.respondPermission({ requestId: first.params.requestId, behavior: 'allow' })
    await until(() =>
      notifications.some(
        (n) => n.method === 'permission.request' && n.params.threadId === thread(4)
      )
    )
    expect(service.scheduler.running).toBe(3)
    for (const n of notifications)
      if (n.method === 'permission.request' && n.params.threadId !== thread(1))
        service.respondPermission({ requestId: n.params.requestId, behavior: 'allow' })
    await settle(notifications, 4)
    expect(service.scheduler.running).toBe(0)
  })

  test('stopping a waiting run takes it out of the line', async () => {
    const { notifications, service } = setup(() => [
      { tool: 'mcp__openpencil__eval', input: { code: '1' } }
    ])
    service.scheduler.setCeiling(1)
    await startThread(service, thread(1))
    await startThread(service, thread(2))
    await until(() => notifications.some((n) => n.method === 'permission.request'))
    await service.interrupt(thread(2))
    expect(service.running()).toEqual([thread(1)])
    await service.interrupt(thread(1))
    await settle(notifications)
    expect(
      notifications.some((n) => n.method === 'run.started' && n.params.threadId === thread(2))
    ).toBe(false)
  })
})

describe('keeping the CLI up', () => {
  const kept = { grace: { visible: 60_000, hidden: 60_000, closed: 60_000 } }

  test('the next message goes to the same process, which remembers the conversation', async () => {
    const { notifications, opened, service } = setup(echoScript, kept)
    await startThread(service, ID, '合言葉は「りんご」です')
    await settle(notifications)
    await service.send({
      documentId: DOC,
      id: ID,
      author: 'sskyt',
      message: { text: '合言葉は何?' }
    })
    await settle(notifications, 2)
    expect(opened).toHaveLength(1)
    const said = notifications
      .flatMap((n) => (n.method === 'message.delta' ? [n.params.text] : []))
      .join('')
    expect(said).toContain('合言葉は「りんご」です。')
    await service.closeAll()
  })

  test('typing starts the process, and the message finds it up', async () => {
    const { notifications, opened, service } = setup(undefined, kept)
    await startThread(service, ID)
    await settle(notifications)
    await service.closeAll()
    expect(service.warm()).toEqual([])

    await service.typing({ documentId: DOC, id: ID, typing: true })
    expect(service.warm()).toEqual([ID])
    expect(opened).toHaveLength(2)
    await service.send({ documentId: DOC, id: ID, author: 'sskyt', message: { text: 'next' } })
    await settle(notifications, 2)
    expect(opened).toHaveLength(2)
    expect(opened[1]?.resume).toBe(true)
    await service.closeAll()
  })

  test('a new effort starts a new process; a new model does not', async () => {
    const { notifications, opened, service } = setup(undefined, kept)
    await startThread(service, ID)
    await settle(notifications)
    const send = (settings: RunSettings, count: number) =>
      service
        .send({ documentId: DOC, id: ID, author: 'sskyt', message: { text: 'x' }, settings })
        .then(() => settle(notifications, count))
    await send({ model: 'scripted-small' }, 2)
    expect(opened).toHaveLength(1)
    await send({ effort: 'high' }, 3)
    expect(opened).toHaveLength(2)
    await service.closeAll()
  })

  test('a process is ended once its grace runs out, sooner when its window is closed', async () => {
    const { notifications, service } = setup(undefined, {
      grace: { visible: 60_000, hidden: 60_000, closed: 20 }
    })
    service.focus({ threadId: ID, open: true, visible: true, focused: false })
    await startThread(service, ID)
    await settle(notifications)
    expect(service.warm()).toEqual([ID])
    // The window closes: the short grace applies from now.
    service.focus({ threadId: ID, open: false, visible: false, focused: false })
    await until(() => service.warm().length === 0)
  })
})

describe('ending as the agent says', () => {
  test('a run the agent marked as waiting on the person ends waiting, and the mark is cleared', async () => {
    const { app, notifications, service } = setup(() => [
      { tool: 'mcp__openpencil__eval', input: { code: '1' } },
      { say: 'Which color do you want?' }
    ])
    await startThread(service, ID)
    await until(() => notifications.some((n) => n.method === 'permission.request'))
    // What the app writes when the agent calls set_thread_summary with state awaitingInput.
    const record = app.threads.get(ID)
    if (!record) throw new Error('no record')
    app.threads.set(ID, { ...record, summary: 'Asked for a color', endState: 'awaitingInput' })
    const request = notifications.find((n) => n.method === 'permission.request')
    if (request?.method !== 'permission.request') throw new Error('no request')
    service.respondPermission({ requestId: request.params.requestId, behavior: 'allow' })
    await until(() => notifications.some((n) => n.method === 'run.ended'))
    await until(() => app.threads.get(ID)?.state === 'awaitingInput')
    expect(app.threads.get(ID)?.endState).toBeUndefined()
    expect(app.threads.get(ID)?.summary).toBe('Asked for a color')
    await service.closeAll()
  })
})

describe('without Claude Code', () => {
  for (const [said, status] of [
    ['is not installed', { found: false, loggedIn: false }],
    ['is not logged in', { found: true, loggedIn: false }]
  ] as const)
    test(`refuses to run when it ${said}`, async () => {
      const { app, service } = setup(undefined, { cliStatus: async () => status })
      await expect(startThread(service, ID)).rejects.toMatchObject({
        code: -32004,
        data: { cli: 'claude', loggedIn: false }
      })
      // Nothing is written: the thread stays unsent in the app.
      expect(app.threads.has(ID)).toBe(false)
    })
})

describe('what outlives the Companion', () => {
  test('a tool allowed for the thread is still allowed after a restart, and the ceiling stays', async () => {
    const store = openStore(':memory:')
    const script: Script = () => [{ tool: 'mcp__openpencil__eval', input: { code: '1' } }]
    const first = setup(script, { store })
    first.service.setMaxParallel(5)
    const stop = (() => {
      const seen = new Set<string>()
      const timer = setInterval(() => {
        for (const n of first.notifications)
          if (n.method === 'permission.request' && !seen.has(n.params.requestId)) {
            seen.add(n.params.requestId)
            first.service.respondPermission({
              requestId: n.params.requestId,
              behavior: 'allow',
              remember: 'thread'
            })
          }
      }, 2)
      return () => clearInterval(timer)
    })()
    await startThread(first.service, ID)
    await settle(first.notifications)
    stop()

    // A new Companion on the same record: same app data, a fresh process.
    const second = setup(script, { store })
    const record = first.app.threads.get(ID)
    if (!record) throw new Error('no record')
    second.app.threads.set(ID, record)
    second.app.lines.set(ID, first.app.lines.get(ID) ?? [])
    await second.service.send({
      documentId: DOC,
      id: ID,
      author: 'sskyt',
      message: { text: 'again' }
    })
    await settle(second.notifications)
    expect(second.notifications.some((n) => n.method === 'permission.request')).toBe(false)
    expect(second.service.scheduler.ceiling).toBe(5)
    store.close()
  })
})

describe('messages between threads', () => {
  test('a message for a thread running now waits for its run, and is marked as relayed', async () => {
    const { app, inputs, notifications, service } = setup(() => [
      { tool: 'mcp__openpencil__eval', input: { code: '1' } },
      { say: 'done' }
    ])
    await startThread(service, ID)
    await until(() => notifications.some((n) => n.method === 'permission.request'))

    const sent = await service.send({
      documentId: DOC,
      id: ID,
      author: 'critic',
      message: { text: '見ました' },
      trigger: 'message',
      via: { thread: thread(9), hop: 2 },
      mode: 'queue'
    })
    expect(sent).toEqual({ queued: true })

    for (const n of notifications)
      if (n.method === 'permission.request')
        service.respondPermission({ requestId: n.params.requestId, behavior: 'allow' })
    await until(() => inputs.length === 2)
    // The agent hears who sent it and where to answer.
    expect(inputs[1]?.prompt).toStartWith(`[Message from the agent critic in thread ${thread(9)}`)
    const started = notifications.filter((n) => n.method === 'run.started')
    expect(started.at(-1)?.method === 'run.started' && started.at(-1)?.params).toMatchObject({
      trigger: 'message',
      startedBy: 'critic'
    })
    await until(() => (app.lines.get(ID) ?? []).some((line) => line.via?.thread === thread(9)))
    const relayed = app.lines.get(ID)?.find((line) => line.via)
    expect(relayed).toMatchObject({ author: 'critic', via: { thread: thread(9), hop: 2 } })
    expect(relayed?.attachments?.text).toBe('見ました')
    await service.interrupt(ID)
  })
})

describe('the design restored to a version (06 §2.4)', () => {
  test('the next run’s agent hears of it first; the person’s line keeps their words', async () => {
    const { app, inputs, notifications, service } = setup()
    await startThread(service, ID)
    await settle(notifications)
    expect(inputs[0]?.prompt).toBe('go')
    app.restores.push({
      versionId: 'v1',
      versionName: 'ヒーロー案 B',
      by: 'mika',
      at: '2026-11-24T05:02:00.000Z'
    })
    await service.send({ documentId: DOC, id: ID, author: 'sskyt', message: { text: 'next' } })
    await until(() => inputs.length === 2)
    expect(inputs[1]?.prompt).toStartWith('(この間に、mika がデザインを版『ヒーロー案 B』(')
    expect(inputs[1]?.prompt).toEndWith('\n\nnext')
    await until(() => (app.lines.get(ID) ?? []).some((line) => line.attachments?.text === 'next'))
  })
})
