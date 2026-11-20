import { describe, expect, test } from 'bun:test'

import {
  threadPatchParamsSchema,
  threadRecordSchema,
  transcriptLineSchema,
  type AgentDef,
  type ThreadNotification,
  type ThreadRecord,
  type TranscriptLine
} from '#threads/protocol/schema'
import { scriptedRunner } from '#threads/runners/scripted'
import type { RunInput } from '#threads/runners/types'
import { createThreadService, type DocumentChannel } from '#threads/threads/service'
import * as v from 'valibot'

const DOC = 'doc-1'
const AGENT: AgentDef = {
  id: 'a_00000001',
  name: 'designer',
  description: 'test',
  color: '#7c3aed',
  runtime: 'claude',
  model: 'claude-opus-5-5',
  effort: 'medium',
  mode: 'auto',
  abilities: ['read', 'edit'],
  skills: [],
  orchestrates: false,
  replyPolicy: 'never',
  maxTurns: 40,
  instructions: 'You design.',
  updatedBy: 'test',
  updatedAt: '2026-11-20T00:00:00.000Z'
}

const documentParams = v.object({
  documentId: v.string(),
  id: v.optional(v.string()),
  threadId: v.optional(v.string())
})
const putParams = v.object({ record: threadRecordSchema })
const appendParams = v.object({ threadId: v.string(), lines: v.array(transcriptLineSchema) })

/**
 * The app's side of `data.*`, kept in memory: what the threads sync room would hold. Every request
 * goes through JSON first, as it does over the socket, so a field sent as `undefined` is lost here too.
 */
function fakeApp() {
  const threads = new Map<string, ThreadRecord>()
  const lines = new Map<string, TranscriptLine[]>()
  const channel: DocumentChannel = {
    async request(method, params) {
      // Serialized and read back, as the socket does: structuredClone would keep `undefined`.
      const sent = v.parse(v.pipe(v.string(), v.parseJson()), JSON.stringify(params))
      const { id = '', threadId = '' } = v.parse(documentParams, sent)
      switch (method) {
        case 'canvas.snapshot':
          return { images: [{ mediaType: 'image/webp', data: 'UklGRg==' }] }
        case 'data.agent.get':
          return { agent: id === AGENT.id ? AGENT : null }
        case 'data.thread.put': {
          const { record } = v.parse(putParams, sent)
          threads.set(record.id, record)
          return { ok: true }
        }
        case 'data.thread.read':
          return { record: threads.get(id) ?? null }
        case 'data.thread.patch': {
          const { patch, clear } = v.parse(threadPatchParamsSchema, sent)
          const record = threads.get(id)
          if (!record) return { ok: false }
          const next: ThreadRecord = { ...record, ...patch }
          for (const field of clear) Reflect.deleteProperty(next, field)
          threads.set(id, next)
          return { ok: true }
        }
        case 'data.lines.load':
          return { lines: lines.get(threadId) ?? [] }
        case 'data.lines.append': {
          const appended = v.parse(appendParams, sent)
          const list = lines.get(appended.threadId) ?? []
          for (const line of appended.lines) list.push(line)
          lines.set(appended.threadId, list)
          return { count: list.length }
        }
        default:
          throw new Error(`unexpected ${method}`)
      }
    }
  }
  return { threads, lines, channel }
}

function setup(script = () => [{ say: 'Done: the button is blue.' }]) {
  const app = fakeApp()
  const notifications: ThreadNotification[] = []
  const inputs: RunInput[] = []
  const runner = scriptedRunner(script, { stepMs: 1 })
  const service = createThreadService({
    runner: {
      start: (input, events) => {
        inputs.push(input)
        return runner.start(input, events)
      }
    },
    channel: (documentId) => (documentId === DOC ? app.channel : null),
    broadcast: (notification) => notifications.push(notification),
    workRoot: '/tmp/openfigma-threads-test',
    mcp: { url: 'http://127.0.0.1:7600/mcp', token: 'secret' },
    peer: { peer: 'p1', user: 'sskyt' }
  })
  return { app, notifications, inputs, service }
}

async function settle(notifications: ThreadNotification[], count = 1) {
  const ended = () =>
    notifications.filter((n) => n.method === 'thread.state' && n.params.state !== 'active').length
  while (ended() < count) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 5)
    })
  }
}

const ID = 't_0123456789abcdef'

describe('thread service', () => {
  test('creates a thread, streams the reply, and shares its session lines', async () => {
    const { app, notifications, inputs, service } = setup()
    await service.create({
      documentId: DOC,
      id: ID,
      agent: AGENT.id,
      anchors: ['1:2'],
      origin: { kind: 'user', by: 'sskyt' },
      title: 'Button',
      author: 'sskyt',
      firstMessage: { text: 'Make the button blue' }
    })
    await settle(notifications)

    expect(inputs[0]?.resume).toBe(false)
    // The first message shows the agent its anchor (FR-B07).
    expect(inputs[0]?.images).toEqual([{ mediaType: 'image/webp', data: 'UklGRg==' }])
    expect(inputs[0]?.mcp?.headers['x-openpencil-chat']).toBe('0123456789abcdef')
    const states = notifications
      .filter((n) => n.method === 'thread.state')
      .map((n) => n.params.state)
    expect(states).toEqual(['active', 'complete'])
    const text = notifications
      .flatMap((n) => (n.method === 'message.delta' ? [n.params.text] : []))
      .join('')
    expect(text).toBe('Done: the button is blue.')

    const shared = app.lines.get(ID) ?? []
    expect(shared.map((line) => line.type)).toEqual(['user', 'assistant'])
    expect(shared[0]?.author).toBe('sskyt')
    expect(shared[1]?.author).toBeUndefined()
    const record = app.threads.get(ID)
    expect(record?.state).toBe('complete')
    expect(record?.runner).toBeUndefined()
    expect(record?.sessions.claude?.id).toMatch(/^[0-9a-f-]{36}$/)
  })

  test('resumes from the shared lines on the next message', async () => {
    const { notifications, inputs, service } = setup()
    await service.create({
      documentId: DOC,
      id: ID,
      agent: AGENT.id,
      anchors: [],
      origin: { kind: 'user', by: 'sskyt' },
      title: 'Button',
      author: 'sskyt',
      firstMessage: { text: 'first' }
    })
    await settle(notifications)
    await service.send({ documentId: DOC, id: ID, author: 'sskyt', message: { text: 'second' } })
    await settle(notifications, 2)

    expect(inputs[1]?.resume).toBe(true)
    expect(inputs[1]?.images).toEqual([])
    expect(inputs[1]?.sessionId).toBe(inputs[0]?.sessionId)
    const history = await inputs[1]?.transcript.load()
    expect(history?.length).toBeGreaterThanOrEqual(2)
  })

  test('refuses a thread another machine is running', async () => {
    const { app, service } = setup()
    app.threads.set(ID, {
      id: ID,
      agent: AGENT.id,
      agentName: 'designer',
      anchors: [],
      title: 'Button',
      state: 'active',
      origin: { kind: 'user', by: 'mika' },
      runner: { peer: 'p2', user: 'mika', since: '2026-11-20T00:00:00.000Z' },
      cli: 'claude',
      settings: {},
      sessions: {},
      createdBy: 'mika',
      createdAt: '2026-11-20T00:00:00.000Z',
      updatedAt: '2026-11-20T00:00:00.000Z'
    })
    expect(
      service.send({ documentId: DOC, id: ID, author: 'sskyt', message: { text: 'hi' } })
    ).rejects.toMatchObject({
      code: -32006
    })
  })

  test('stops a run when interrupted', async () => {
    const { notifications, service } = setup(() => [
      { say: 'one two three four five six seven eight nine ten' }
    ])
    await service.create({
      documentId: DOC,
      id: ID,
      agent: AGENT.id,
      anchors: [],
      origin: { kind: 'user', by: 'sskyt' },
      title: 'Long',
      author: 'sskyt',
      firstMessage: { text: 'talk' }
    })
    await service.interrupt(ID)
    await settle(notifications)
    const ended = notifications.find((n) => n.method === 'run.ended')
    expect(ended?.method === 'run.ended' && ended.params.result).toBe('interrupted')
  })
})
