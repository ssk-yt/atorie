import { afterEach, describe, expect, test } from 'bun:test'

import type { ThreadRecord } from '@open-pencil/threads/protocol'

import { elapsedLabel, threadProgress } from '@/app/threads/live/progress'
import { forgetSent, noteSent, sentMessages, type SentMessage } from '@/app/threads/live/sent'
import { shownLines } from '@/app/threads/live/shown'
import { live } from '@/app/threads/live/state'
import type { MockLine, MockThread } from '@/app/threads/mock/store'

const ID = 't_0123456789abcdef'
const mine: MockLine = { role: 'user', author: 'me', text: 'hello' }
const reply = (fields: Partial<MockLine>): MockLine => ({
  role: 'assistant',
  author: 'designer',
  streaming: true,
  ...fields
})

function thread(fields: Partial<MockThread>): MockThread {
  return {
    id: ID,
    agent: { name: 'designer', color: '#7c3aed' },
    title: 'A thread',
    state: 'complete',
    stateDetail: '',
    anchor: null,
    hop: 0,
    lines: [mine],
    usage: { tokens: '0', cost: '$0.00' },
    updatedAtLabel: '今',
    ...fields
  }
}

function sent(accepted: Promise<string | null>): SentMessage {
  return Object.assign(Object.create(null), {
    author: 'me',
    abort: new AbortController(),
    accepted,
    putBack: () => undefined
  })
}

afterEach(() => {
  live.starting.clear()
  live.runs.clear()
  sentMessages.clear()
})

describe('what the end of a conversation says (05 §5.6)', () => {
  test('why a message waits, before anything of its run', () => {
    const waiting = thread({ state: 'pending', waiting: true, stateDetail: 'メモリの空き待ち' })
    live.starting.set(ID, 1)
    expect(threadProgress(waiting)).toEqual({ text: 'メモリの空き待ち', waits: true })
  })

  test('that the agent is starting, from sending until its run', async () => {
    noteSent(ID, sent(Promise.resolve('r_00000001')))
    expect(threadProgress(thread({}))?.text).toBe('準備中')
    await Bun.sleep(0)
    expect(threadProgress(thread({}))?.text).toBe('準備中')
    forgetSent(ID, 'r_00000001')
    expect(threadProgress(thread({}))).toBeNull()
  })

  test('nothing for a message that never went', async () => {
    noteSent(ID, sent(Promise.resolve(null)))
    await Bun.sleep(0)
    expect(threadProgress(thread({}))).toBeNull()
  })

  test('nothing once it failed to start, but an earlier error is not its own', () => {
    const at = Date.parse('2026-12-25T00:00:10.000Z')
    const record = (updatedAt: string): ThreadRecord => ({
      id: ID,
      agent: 'a_00000001',
      agentName: 'designer',
      anchors: [],
      title: 'A thread',
      state: 'error',
      origin: { kind: 'user', by: 'me' },
      cli: 'claude',
      settings: {},
      sessions: {},
      createdBy: 'me',
      createdAt: '2026-12-25T00:00:00.000Z',
      updatedAt
    })
    live.starting.set(ID, at)
    shownLines(record('2026-12-25T00:00:05.000Z'), [], 'designer', [])
    expect(live.starting.has(ID)).toBe(true)
    shownLines(record('2026-12-25T00:00:12.000Z'), [], 'designer', [])
    expect(live.starting.has(ID)).toBe(false)
  })

  test('that the agent goes on after its words and calls so far', () => {
    const tools = [{ name: 'describe', detail: '', status: 'ok' as const }]
    const lines = [mine, reply({ text: 'I will fix it.', tools })]
    expect(threadProgress(thread({ state: 'active', lines }))?.text).toBe('作業中')
    expect(threadProgress(thread({ state: 'complete', lines: [mine] }))).toBeNull()
  })

  test('that the agent thinks, while its reply is empty, and for how long', () => {
    live.runs.set(ID, { runId: 'r_00000001', text: '', tools: [], startedAt: 1_000 })
    const lines = [mine, reply({ text: '' })]
    expect(threadProgress(thread({ state: 'active', lines }))).toEqual({
      text: '考え中',
      waits: false,
      thinks: true,
      since: 1_000
    })
    expect([7_900, 754_000, -5].map(elapsedLabel)).toEqual(['0:07', '12:34', '0:00'])
  })

  test('nothing where something else says it', () => {
    const active = (line: MockLine) => thread({ state: 'active', lines: [mine, line] })
    expect(threadProgress(active({ role: 'system', author: '', compaction: 'running' }))).toBeNull()
    expect(
      threadProgress(thread({ state: 'awaitingInput', lines: [mine, reply({ text: 'a' })] }))
    ).toBeNull()
  })
})
