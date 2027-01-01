import { describe, expect, test } from 'bun:test'

import { LINES_WAITING } from '#threads/protocol/compaction'
import { AppSilentError } from '#threads/protocol/errors'
import type { TranscriptLine } from '#threads/protocol/schema'
import { endsTurn } from '#threads/runners/claude'
import { scriptedRunner } from '#threads/runners/scripted'
import type { SessionEntry, SessionOptions } from '#threads/runners/types'
import { createRecords } from '#threads/threads/records'
import * as v from 'valibot'

import { AGENT, DOC, ID, settle, setup } from './harness'

/*
 * What the CLI says reaches the shared record though the app fails to write it for a while, or it
 * comes with no run going: nothing of a conversation is dropped without a word.
 */

const WARM = { grace: { visible: 60_000, hidden: 60_000, closed: 60_000 } }
const QUICK = { ...WARM, writeRetryMs: [1, 1, 1], writeLaterMs: 20 }

const first = (text: string) => ({
  documentId: DOC,
  id: ID,
  agent: AGENT.id,
  anchors: [],
  origin: { kind: 'user' as const, by: 'sskyt' },
  title: 'Button',
  author: 'sskyt',
  firstMessage: { text }
})
const next = (text: string) => ({ documentId: DOC, id: ID, author: 'sskyt', message: { text } })

const entrySchema = v.object({ uuid: v.string(), parentUuid: v.nullable(v.string()) })
const textOf = (lines: TranscriptLine[] = []) => lines.map((line) => line.raw).join('\n')

/** Each line follows the one before it, so a CLI resuming from the last reads them all. */
function expectOneChain(lines: TranscriptLine[] = []) {
  const entries = lines.map((line) =>
    v.parse(v.pipe(v.string(), v.parseJson(), entrySchema), line.raw)
  )
  expect(entries.map((entry) => entry.parentUuid)).toEqual([
    null,
    ...entries.slice(0, -1).map((entry) => entry.uuid)
  ])
}

async function until(check: () => boolean) {
  for (let tries = 0; !check(); tries++) {
    if (tries > 400) throw new Error('timed out')
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 5)
    })
  }
}

describe('lines the app fails to write', () => {
  test('are asked again within the run, in order and once', async () => {
    const { app, notifications, service } = setup(() => [{ say: 'The reply.' }], QUICK)
    app.failing.appends = 3
    await service.create(first('Make it blue'))
    await settle(notifications)

    const lines = app.lines.get(ID) ?? []
    expect(lines.map((line) => [line.type, line.author])).toEqual([
      ['user', 'sskyt'],
      ['assistant', undefined]
    ])
    expectOneChain(lines)
    await service.closeAll()
  })

  test('go later without another message when the run could not get them written', async () => {
    const { app, notifications, service } = setup(() => [{ say: 'The reply.' }], QUICK)
    app.failing.appends = 12
    await service.create(first('Make it blue'))
    await until(() => app.threads.get(ID)?.stateReason === LINES_WAITING)
    expect(app.lines.get(ID) ?? []).toEqual([])
    expect(notifications.some((sent) => sent.method === 'run.ended')).toBe(true)

    await until(() => (app.lines.get(ID) ?? []).length === 2)
    expect(textOf(app.lines.get(ID))).toContain('The reply.')
    expectOneChain(app.lines.get(ID))
    await until(() => app.threads.get(ID)?.stateReason === undefined)
    expect(app.threads.get(ID)?.state).toBe('complete')
    await service.closeAll()
  })

  test('go before those of the next run, which carries on from them', async () => {
    const extra = { ...QUICK, grace: { visible: 0, hidden: 0, closed: 0 }, writeLaterMs: 60_000 }
    const { app, notifications, service, opened } = setup(() => [{ say: 'Said.' }], extra)
    app.failing.appends = 8
    await service.create(first('one'))
    await until(() => app.threads.get(ID)?.stateReason === LINES_WAITING)
    await service.send(next('two'))
    await settle(notifications, 2)

    const lines = app.lines.get(ID) ?? []
    expect(lines.flatMap((line) => line.attachments?.text ?? [])).toEqual(['one', 'two'])
    expectOneChain(lines)
    expect(opened.at(-1)?.resume).toBe(true)
    await service.closeAll()
  })

  test('follow what another machine said meanwhile', async () => {
    const { app, service } = setup(() => [{ say: 'Late.' }], { ...QUICK, writeLaterMs: 60_000 })
    app.failing.appends = 8
    await service.create(first('one'))
    await until(() => app.threads.get(ID)?.stateReason === LINES_WAITING)
    const raw = JSON.stringify({ type: 'assistant', uuid: 'other', parentUuid: null })
    app.lines.set(ID, [{ uuid: 'other', cli: 'claude', type: 'assistant', ts: '', raw }])

    await service.tabReturned(DOC)
    expect(app.lines.get(ID)).toHaveLength(3)
    expectOneChain(app.lines.get(ID))
    await service.closeAll()
  })
})

test('a line the CLI writes after its run is shown without another message', async () => {
  let session: SessionOptions | undefined
  const runner = scriptedRunner(() => [{ say: 'Working on it.' }], { stepMs: 1 })
  const { app, notifications, service } = setup(undefined, {
    ...QUICK,
    runner: {
      models: () => runner.models(),
      open: (options) => {
        session = options
        return runner.open(options)
      }
    }
  })
  await service.create(first('Go'))
  await settle(notifications)
  await until(() => !app.threads.get(ID)?.runner)

  const late: SessionEntry = {
    type: 'assistant',
    uuid: crypto.randomUUID(),
    parentUuid: 'elsewhere',
    message: { role: 'assistant', content: [{ type: 'text', text: 'It is done.' }] }
  }
  await session?.transcript.append([late])
  expect(textOf(app.lines.get(ID))).toContain('It is done.')
  expectOneChain(app.lines.get(ID))
  await service.closeAll()
})

describe('a tab that lags', () => {
  const channel = (answers: (() => unknown)[]) => ({
    request: async () => answers.shift()?.()
  })
  const silent = () => {
    throw new AppSilentError('data.thread.read')
  }

  test('is asked again when it does not answer in time, a few times at most', async () => {
    const slow = channel([silent, () => 'read'])
    const records = createRecords({ channel: () => slow, broadcast: () => undefined })
    expect(await records.channelOf(DOC).request('data.thread.read', {})).toBe('read')

    const stuck = channel([silent, silent, silent, () => 'read'])
    const other = createRecords({ channel: () => stuck, broadcast: () => undefined })
    expect(other.channelOf(DOC).request('data.thread.read', {})).rejects.toThrow('did not answer')
  })

  test('is waited for while it catches up, and refused at once when there is none', async () => {
    const back = channel([() => 'read'])
    const records = createRecords({
      channel: () => null,
      broadcast: () => undefined,
      catchingUp: (documentId) => documentId === DOC,
      awaitChannel: async () => back
    })
    expect(await records.channelOf(DOC).request('data.thread.read', {})).toBe('read')
    expect(() => records.channelOf('other')).toThrow('No tab has this document open')
  })
})

test('only the result of the message sent ends its turn', () => {
  expect(endsTurn({ user_message_uuid: 'a', user_message_uuids: ['a', 'b'] }, 'b')).toBe(true)
  expect(endsTurn({ user_message_uuid: 'a' }, 'b')).toBe(false)
  expect(endsTurn({ origin: { kind: 'task-notification' } }, 'b')).toBe(false)
  expect(endsTurn({}, 'b')).toBe(true)
})
