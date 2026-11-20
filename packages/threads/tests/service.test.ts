import { describe, expect, test } from 'bun:test'

import {
  permissionRespondParamsSchema,
  threadPatchParamsSchema,
  threadRecordSchema,
  transcriptLineSchema,
  type AgentDef,
  type ThreadNotification,
  type ThreadRecord,
  type TranscriptLine
} from '#threads/protocol/schema'
import { scriptedRunner, type Script } from '#threads/runners/scripted'
import type { RunInput } from '#threads/runners/types'
import {
  createThreadService,
  type DocumentChannel,
  type ThreadServiceOptions
} from '#threads/threads/service'
import { encode } from 'js-base64'
import * as v from 'valibot'

const DOC = 'doc-1'
const AGENT: AgentDef = {
  id: 'a_00000001',
  name: 'designer',
  description: 'test',
  color: '#7c3aed',
  runtime: 'claude',
  model: 'scripted-large',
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
const blobParams = v.object({ sha256: v.string(), mediaType: v.string(), data: v.string() })
const appendParams = v.object({ threadId: v.string(), lines: v.array(transcriptLineSchema) })

/** The fake app's blobs, layers and comments, as `data.blob.*` and the readers answer. */
function attachmentAnswer(
  method: string,
  sent: unknown,
  blobs: Map<string, { mediaType: string; data: string }>
): unknown {
  switch (method) {
    case 'data.blob.put': {
      const blob = v.parse(blobParams, sent)
      blobs.set(blob.sha256, { mediaType: blob.mediaType, data: blob.data })
      return { ok: true, uploaded: false }
    }
    case 'data.blob.get': {
      const { sha256 } = v.parse(v.object({ sha256: v.string() }), sent)
      return blobs.get(sha256) ?? { missing: true }
    }
    case 'canvas.layers.read': {
      const { nodeIds } = v.parse(v.object({ nodeIds: v.array(v.string()) }), sent)
      return {
        layers: nodeIds.map((nodeId) => ({
          id: nodeId,
          name: 'Button | Primary',
          type: 'FRAME'
        }))
      }
    }
    case 'data.comments.read': {
      const { ids } = v.parse(v.object({ ids: v.array(v.string()) }), sent)
      return {
        comments: ids.map((commentId) => ({
          id: commentId,
          author: 'mika',
          text: 'The contrast is low\non dark backgrounds',
          layer: 'Button'
        }))
      }
    }
    default:
      return null
  }
}

/**
 * The app's side of `data.*`, kept in memory: what the threads sync room would hold. Every request
 * goes through JSON first, as it does over the socket, so a field sent as `undefined` is lost here too.
 */
function fakeApp() {
  const threads = new Map<string, ThreadRecord>()
  const lines = new Map<string, TranscriptLine[]>()
  const blobs = new Map<string, { mediaType: string; data: string }>()
  const channel: DocumentChannel = {
    async request(method, params) {
      // Serialized and read back, as the socket does: structuredClone would keep `undefined`.
      const sent = v.parse(v.pipe(v.string(), v.parseJson()), JSON.stringify(params))
      const { id = '', threadId = '' } = v.parse(documentParams, sent)
      const attached = attachmentAnswer(method, sent, blobs)
      if (attached) return attached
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
  return { threads, lines, blobs, channel }
}

function setup(
  script: Script = () => [{ say: 'Done: the button is blue.' }],
  extra: Partial<ThreadServiceOptions> = {}
) {
  const app = fakeApp()
  const notifications: ThreadNotification[] = []
  const inputs: RunInput[] = []
  const runner = scriptedRunner(script, { stepMs: 1 })
  const service = createThreadService({
    runner: {
      models: runner.models,
      start: (input, events) => {
        inputs.push(input)
        return runner.start(input, events)
      }
    },
    channel: (documentId) => (documentId === DOC ? app.channel : null),
    broadcast: (notification) => notifications.push(notification),
    workRoot: '/tmp/openfigma-threads-test',
    mcp: { url: 'http://127.0.0.1:7600/mcp', token: 'secret' },
    peer: { peer: 'p1', user: 'sskyt' },
    readOnlyTools: async () => new Set(['get_selection']),
    ...extra
  })
  return { app, notifications, inputs, service }
}

async function settle(notifications: ThreadNotification[], count = 1) {
  const ended = () =>
    notifications.filter(
      (n) =>
        n.method === 'thread.state' && (n.params.state === 'complete' || n.params.state === 'error')
    ).length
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

const EDITS: Script = () => [
  { tool: 'mcp__openpencil__get_selection', input: {}, result: '[]' },
  { tool: 'mcp__openpencil__set_fill', input: { id: '1:2', color: '#2563eb' } },
  { tool: 'mcp__openpencil__eval', input: { code: 'return 1' }, result: '1' },
  { say: 'done' }
]

function start(service: ReturnType<typeof setup>['service'], mode: 'auto' | 'ask' | 'plan') {
  return service.create({
    documentId: DOC,
    id: ID,
    agent: AGENT.id,
    anchors: [],
    origin: { kind: 'user', by: 'sskyt' },
    title: 'Permissions',
    author: 'sskyt',
    firstMessage: { text: 'edit' },
    settings: { mode }
  })
}

/** Answers each permission box as it opens, with the answer for its tool. */
function answer(
  notifications: ThreadNotification[],
  service: ReturnType<typeof setup>['service'],
  reply: (tool: string) => { behavior: 'allow' | 'deny'; remember?: 'thread' } | null
) {
  const seen = new Set<string>()
  const timer = setInterval(() => {
    for (const n of notifications) {
      if (n.method !== 'permission.request' || seen.has(n.params.requestId)) continue
      seen.add(n.params.requestId)
      const decision = reply(n.params.toolName)
      // Read as the Companion reads the app's answer off the socket.
      if (decision)
        service.respondPermission(
          v.parse(permissionRespondParamsSchema, { requestId: n.params.requestId, ...decision })
        )
    }
  }, 2)
  return () => clearInterval(timer)
}

const asked = (notifications: ThreadNotification[]) =>
  notifications.flatMap((n) => (n.method === 'permission.request' ? [n.params.toolName] : []))
const results = (notifications: ThreadNotification[]) =>
  notifications.flatMap((n) => (n.method === 'tool.result' ? [n.params.ok] : []))

describe('permissions', () => {
  test('Auto lets design tools through and asks for eval', async () => {
    const { notifications, service } = setup(EDITS)
    const stop = answer(notifications, service, () => ({ behavior: 'allow' }))
    await start(service, 'auto')
    await settle(notifications)
    stop()
    expect(asked(notifications)).toEqual(['mcp__openpencil__eval'])
    expect(results(notifications)).toEqual([true, true, true])
    const states = notifications.flatMap((n) => (n.method === 'thread.state' ? [n.params] : []))
    expect(states.map((s) => s.state)).toEqual(['active', 'awaitingInput', 'active', 'complete'])
    expect(states[1]?.reason).toBe('permission: eval')
    const resolved = notifications.find((n) => n.method === 'permission.resolved')
    expect(resolved?.method === 'permission.resolved' && resolved.params.by).toBe('person')
  })

  test('Ask asks for every edit, and a denial fails the call with the reason', async () => {
    const { notifications, service, app } = setup(EDITS)
    const stop = answer(notifications, service, (tool) =>
      tool.endsWith('set_fill') ? { behavior: 'deny' } : { behavior: 'allow' }
    )
    await start(service, 'ask')
    await settle(notifications)
    stop()
    expect(asked(notifications)).toEqual(['mcp__openpencil__set_fill', 'mcp__openpencil__eval'])
    expect(results(notifications)).toEqual([true, false, true])
    const denied = (app.lines.get(ID) ?? []).find((line) => line.raw.includes('denied set_fill'))
    expect(denied).toBeDefined()
  })

  test('Plan reads, and denies edits without asking', async () => {
    const { notifications, service } = setup(EDITS)
    await start(service, 'plan')
    await settle(notifications)
    expect(asked(notifications)).toEqual([])
    expect(results(notifications)).toEqual([true, false, false])
  })

  test('an unanswered box denies on its own', async () => {
    const { notifications, service } = setup(EDITS, { permissionTimeoutMs: 20 })
    await start(service, 'auto')
    await settle(notifications)
    expect(results(notifications)).toEqual([true, true, false])
    const resolved = notifications.find((n) => n.method === 'permission.resolved')
    expect(resolved?.method === 'permission.resolved' && resolved.params.by).toBe('timeout')
    const waiting = notifications.flatMap((n) =>
      n.method === 'awaiting.changed' ? [n.params.waiting] : []
    )
    expect(waiting).toEqual([true, false])
  })

  test('allowing for the thread stops asking for that tool in it', async () => {
    const { notifications, service } = setup(EDITS)
    const stop = answer(notifications, service, () => ({ behavior: 'allow', remember: 'thread' }))
    await start(service, 'auto')
    await settle(notifications)
    await service.send({ documentId: DOC, id: ID, author: 'sskyt', message: { text: 'again' } })
    await settle(notifications, 2)
    stop()
    expect(asked(notifications)).toEqual(['mcp__openpencil__eval'])
  })

  test('stopping the run denies the box it waits on', async () => {
    const { notifications, service } = setup(EDITS)
    await start(service, 'auto')
    while (asked(notifications).length === 0)
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 2)
      })
    await service.interrupt(ID)
    await settle(notifications)
    const resolved = notifications.find((n) => n.method === 'permission.resolved')
    expect(resolved?.method === 'permission.resolved' && resolved.params.by).toBe('interrupted')
    expect(() =>
      service.respondPermission({ requestId: 'q_00000000', behavior: 'allow' })
    ).toThrow()
  })
})

describe('models and usage', () => {
  test('a model this machine lacks runs on the nearest, and the conversation says so', async () => {
    const { app, notifications, inputs, service } = setup()
    await service.create({
      documentId: DOC,
      id: ID,
      agent: AGENT.id,
      anchors: [],
      origin: { kind: 'user', by: 'sskyt' },
      title: 'Opus',
      author: 'sskyt',
      firstMessage: { text: 'hi' },
      settings: { model: 'claude-opus-5-5' }
    })
    await settle(notifications)
    // The thread asks for claude-opus-5-5; the stand-in offers only its own two.
    expect(inputs[0]?.model).toBe('scripted-large')
    const started = notifications.find((n) => n.method === 'run.started')
    expect(started?.method === 'run.started' && started.params.model).toBe('scripted-large')
    const notice = (app.lines.get(ID) ?? []).find((line) => line.notice)
    expect(notice?.notice).toEqual({
      kind: 'modelFallback',
      from: 'claude-opus-5-5',
      to: 'scripted-large'
    })
    // The thread keeps the model it asked for.
    expect(app.threads.get(ID)?.settings.model).toBe('claude-opus-5-5')

    await service.send({ documentId: DOC, id: ID, author: 'sskyt', message: { text: 'again' } })
    await settle(notifications, 2)
    // Notices never go back to the CLI.
    const resumed = (await inputs[1]?.transcript.load()) ?? []
    expect(resumed.some((entry) => entry.uuid === notice?.uuid)).toBe(false)
  })

  test('a chosen alias and an effort the model lacks are read as the model offers them', async () => {
    const { notifications, inputs, service } = setup()
    await service.create({
      documentId: DOC,
      id: ID,
      agent: AGENT.id,
      anchors: [],
      origin: { kind: 'user', by: 'sskyt' },
      title: 'Small',
      author: 'sskyt',
      firstMessage: { text: 'hi' },
      settings: { model: 'small', effort: 'high' }
    })
    await settle(notifications)
    expect(inputs[0]?.model).toBe('scripted-small')
    expect(inputs[0]?.effort).toBe('low')
    expect(
      notifications.some((n) => n.method === 'message.completed' && n.params.line.notice)
    ).toBe(false)
  })

  test("each run adds to the thread's usage and reports its context", async () => {
    const { app, notifications, service } = setup()
    await start(service, 'auto')
    await settle(notifications)
    await service.send({ documentId: DOC, id: ID, author: 'sskyt', message: { text: 'more' } })
    await settle(notifications, 2)
    const usage = app.threads.get(ID)?.usage
    expect(usage?.runs).toBe(2)
    expect(usage?.costUsd).toBeCloseTo(0.02)
    expect(usage?.contextWindow).toBe(200_000)
    const reports = notifications.flatMap((n) => (n.method === 'context.usage' ? [n.params] : []))
    expect(reports).toHaveLength(2)
    expect(reports[1]?.used).toBeGreaterThan(reports[0]?.used ?? Infinity)
  })

  test('lists the models the CLI offers', async () => {
    const { service } = setup()
    const { models } = await service.models()
    expect(models.map((model) => model.id)).toEqual(['scripted-large', 'scripted-small'])
  })
})

describe('attachments', () => {
  test('the message the CLI gets carries the layers, comments, files and images', async () => {
    const { app, notifications, inputs, service } = setup()
    const png = encode('fake png')
    const notes = encode('# Notes\nUse 8px steps')
    app.blobs.set('a'.repeat(64), { mediaType: 'image/png', data: png })
    app.blobs.set('b'.repeat(64), { mediaType: 'text/markdown', data: notes })
    await service.create({
      documentId: DOC,
      id: ID,
      agent: AGENT.id,
      anchors: [],
      origin: { kind: 'user', by: 'sskyt' },
      title: 'Attached',
      author: 'sskyt',
      firstMessage: {
        text: 'Follow the notes',
        layers: ['1:2'],
        comments: ['c1'],
        images: [{ sha256: 'a'.repeat(64), mediaType: 'image/png' }],
        files: [
          { name: '../../notes.md', sha256: 'b'.repeat(64), mediaType: 'text/markdown', bytes: 21 }
        ]
      }
    })
    await settle(notifications)
    const prompt = inputs[0]?.prompt ?? ''
    expect(prompt.startsWith('Follow the notes')).toBe(true)
    expect(prompt).toContain('| 1:2 | Button \\| Primary | FRAME |')
    expect(prompt).toContain(
      '> mika on Button (comment c1):\n> The contrast is low\n> on dark backgrounds'
    )
    expect(prompt).toContain('- attachments/notes.md (text/markdown, 21 bytes)')
    expect(inputs[0]?.images).toContainEqual({ mediaType: 'image/png', data: png })
    const written = await Bun.file(`${inputs[0]?.cwd}/attachments/notes.md`).text()
    expect(written).toBe('# Notes\nUse 8px steps')
    // The transcript keeps what was sent, not the composed text, for the window and for undo.
    const human = (app.lines.get(ID) ?? []).find((line) => line.author === 'sskyt')
    expect(human?.attachments?.text).toBe('Follow the notes')
  })

  test('a large tool result goes out as a blob and comes back on resume', async () => {
    const big = 'x'.repeat(20_000)
    const { app, notifications, inputs, service } = setup(() => [
      { tool: 'mcp__openpencil__get_page_tree', input: {}, result: big },
      { say: 'read it' }
    ])
    await start(service, 'auto')
    await settle(notifications)
    const lines = app.lines.get(ID) ?? []
    const result = lines.find((line) => line.raw.includes('tool_result'))
    expect(result?.raw).toMatch(/\[tool result sha256:[0-9a-f]{64} omitted\]/)
    expect(result?.raw.length).toBeLessThan(2000)
    expect(app.blobs.size).toBe(1)

    await service.send({ documentId: DOC, id: ID, author: 'sskyt', message: { text: 'again' } })
    await settle(notifications, 2)
    const resumed = JSON.stringify(await inputs[1]?.transcript.load())
    expect(resumed).toContain(big)
  })
})
