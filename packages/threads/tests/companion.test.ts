import { describe, expect, test } from 'bun:test'

import { createCompanion } from '#threads/companion'
import { AppClosedError } from '#threads/protocol/errors'
import { RUNNER_LOST } from '#threads/protocol/locks'
import { PROTOCOL_VERSION } from '#threads/protocol/schema'
import { scriptedRunner } from '#threads/runners/scripted'
import type { Connection } from '#threads/server/socket'

import { AGENT, DOC, fakeApp, ID } from './harness'

/*
 * The Companion's tabs (03 §2.1, §2.7): which page a run's lock names, and what happens to a run
 * when every tab of its document leaves.
 */

type App = ReturnType<typeof fakeApp>

let nextId = 1
/** A tab, answering `data.*` from the in-memory threads room. */
function tab(app: App): Connection & { notes: { method: string; params: unknown }[] } {
  const notes: { method: string; params: unknown }[] = []
  return {
    id: nextId++,
    notes,
    notify: (method, params) => notes.push({ method, params }),
    request: (method, params) => app.channel.request(method, params)
  }
}

function companion(app: App, script = () => [{ say: 'one two three four five six seven' }]) {
  const companion = createCompanion({
    detectCLIs: async () => ({
      claude: { found: true, loggedIn: true },
      codex: { found: false, loggedIn: false }
    }),
    runner: scriptedRunner(script, { stepMs: 5 }),
    workRoot: '/tmp/atorie-threads-test',
    readOnlyTools: async () => new Set(),
    appGoneMs: 30
  })
  const call = (method: string, params: unknown, connection: Connection) => {
    const handler = companion.methods.get(method)
    if (!handler) throw new Error(`no ${method}`)
    return handler(params, connection)
  }
  async function join(connection: Connection, peerId: string) {
    companion.onConnect(connection)
    await call(
      'companion.hello',
      {
        protocol: PROTOCOL_VERSION,
        appVersion: 'test',
        peerId,
        userName: 'sskyt',
        documentIds: []
      },
      connection
    )
    await call('threads.subscribe', { documentId: DOC }, connection)
  }
  return { companion, call, join }
}

async function until(check: () => boolean) {
  for (let tries = 0; !check(); tries++) {
    if (tries > 400) throw new Error('timed out')
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 5)
    })
  }
}

const createParams = {
  documentId: DOC,
  id: ID,
  agent: AGENT.id,
  anchors: [],
  origin: { kind: 'user', by: 'sskyt' },
  title: 'Button',
  author: 'sskyt',
  firstMessage: { text: 'go' }
}

describe('the Companion and its tabs', () => {
  test("a run's lock names the page that asked for it, not the last to say hello", async () => {
    const app = fakeApp()
    const { companion: c, call, join } = companion(app)
    const first = tab(app)
    const second = tab(app)
    await join(first, 'page-1')
    await join(second, 'page-2')
    await call('threads.create', createParams, first)
    await until(() => !!app.threads.get(ID)?.runner)
    expect(app.threads.get(ID)?.runner?.peer).toBe('page-1')
    const started = first.notes.find((note) => note.method === 'run.started')
    expect(started?.params).toMatchObject({ peer: 'page-1' })
    await c.close()
  })

  test('in Cloud, a lock names the account and its name, not the name the page took', async () => {
    const app = fakeApp()
    const { companion: c, call, join } = companion(app)
    const first = tab(app)
    await join(first, 'page-1')
    await call('threads.create', { ...createParams, author: 'Tester', account: 'account-1' }, first)
    await until(() => !!app.threads.get(ID)?.runner)
    expect(app.threads.get(ID)?.runner).toMatchObject({ user: 'Tester', account: 'account-1' })
    await c.close()
  })

  test('a run stops when no tab of its document comes back, and its lock goes later', async () => {
    const app = fakeApp()
    const { companion: c, join } = companion(app, () => [
      { say: Array.from({ length: 40 }, (_, index) => `word${index}`).join(' ') }
    ])
    const first = tab(app)
    await join(first, 'page-1')
    // A tab on another document hears what every tab hears.
    const elsewhere = tab(app)
    c.onConnect(elsewhere)
    await c.methods.get('threads.create')?.(createParams, first)
    await until(() => !!app.threads.get(ID)?.runner)
    c.onDisconnect(first)
    // Thirty milliseconds with no tab: the run stops.
    await until(() => elsewhere.notes.some((note) => note.method === 'run.ended'))
    expect(elsewhere.notes.find((note) => note.method === 'thread.lockLost')?.params).toMatchObject(
      { threadId: ID, by: null }
    )
    expect(app.threads.get(ID)?.runner?.peer).toBe('page-1')

    const back = tab(app)
    await join(back, 'page-1')
    await until(() => !app.threads.get(ID)?.runner)
    expect(app.threads.get(ID)?.stateReason).toBe(RUNNER_LOST)
    await c.close()
  })

  test('a run goes on when its tab reloads within the wait', async () => {
    const app = fakeApp()
    const { companion: c, join } = companion(app, () => [
      { say: Array.from({ length: 12 }, (_, index) => `word${index}`).join(' ') }
    ])
    const first = tab(app)
    await join(first, 'page-1')
    await c.methods.get('threads.create')?.(createParams, first)
    await until(() => !!app.threads.get(ID)?.runner)
    c.onDisconnect(first)
    const reloaded = tab(app)
    await join(reloaded, 'page-1')
    await until(() => app.threads.get(ID)?.state === 'complete')
    expect(app.threads.get(ID)?.runner).toBeUndefined()
    expect(app.lines.get(ID)?.some((line) => line.raw.includes('word11'))).toBe(true)
    await c.close()
  })

  test('a run goes on with a phone locked, again and again, before it took the lines', async () => {
    const app = fakeApp()
    const { companion: c, join } = companion(app, () => [{ say: 'kept' }])
    /** A tab that is asked to write lines and leaves without an answer. */
    const locked = () => {
      const leaving = Promise.withResolvers<never>()
      const asked = Promise.withResolvers<undefined>()
      const base = tab(app)
      const request: Connection['request'] = (method, params) => {
        if (method !== 'data.lines.append') return base.request(method, params)
        asked.resolve(undefined)
        return leaving.promise
      }
      return {
        tab: { ...base, request },
        asked: asked.promise,
        leave: () => leaving.reject(new AppClosedError())
      }
    }
    let phone = locked()
    await join(phone.tab, 'phone')
    await c.methods.get('threads.create')?.(createParams, phone.tab)
    for (let time = 0; time < 3; time++) {
      await phone.asked
      c.onDisconnect(phone.tab)
      phone.leave()
      phone = locked()
      if (time < 2) await join(phone.tab, 'phone')
    }
    await join(tab(app), 'phone')
    await until(() => app.threads.get(ID)?.state === 'complete')
    const said = (app.lines.get(ID) ?? []).filter((line) => line.raw.includes('kept'))
    expect(said).toHaveLength(1)
    await c.close()
  })
})

describe('a run that ends while its tab is out of step', () => {
  test("is settled once the tab is back: the person's message stays and the lock goes", async () => {
    const app = fakeApp()
    // The CLI writes nothing until its reply is done, as Claude Code may.
    const { companion: c, join } = companion(app, () => [{ say: 'one two three four' }])
    const first = tab(app)
    await join(first, 'page-1')
    await c.methods.get('threads.create')?.(createParams, first)
    await until(() => !!app.threads.get(ID)?.runner)
    app.step.out = true
    // Thirty milliseconds out of step: what waited is given up.
    await until(() => first.notes.some((note) => note.method === 'thread.lockLost'))
    app.step.out = false
    await c.methods.get('threads.subscribe')?.({ documentId: DOC }, first)
    await until(() => !app.threads.get(ID)?.runner)
    expect(app.threads.get(ID)?.stateReason).toBe(RUNNER_LOST)
    const people = (app.lines.get(ID) ?? []).filter((line) => line.author === 'sskyt')
    expect(people).toHaveLength(1)
    await c.close()
  })
})
