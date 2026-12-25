import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

import type { RunSettings } from '#threads/protocol/schema'
import { agyModelsIn, agyRunner, agyTool } from '#threads/runners/agy'
import { asWritten } from '#threads/runners/cli-session'
import { codexLimits, codexLimitsFor, codexRunner } from '#threads/runners/codex'
import { conversationText } from '#threads/runners/history'
import type { ThreadServiceOptions } from '#threads/threads/service'

import { AGENT, DOC, ID, settle, setup } from './harness'

const fake = (name: string) => join(import.meta.dir, 'fakes', `${name}.ts`)
const runners = {
  codex: codexRunner({ executable: fake('codex') }),
  agy: agyRunner({ executable: fake('agy') })
}

function startThread(
  service: ReturnType<typeof setup>['service'],
  text: string,
  settings?: RunSettings
) {
  return service.create({
    documentId: DOC,
    id: ID,
    agent: AGENT.id,
    anchors: [],
    origin: { kind: 'user', by: 'sskyt' },
    title: 'A thread',
    author: 'sskyt',
    firstMessage: { text },
    settings
  })
}

/** A thread on the stand-ins, and what each message after the first runs on. */
function conversation(extra: Partial<ThreadServiceOptions> = {}) {
  const made = setup(undefined, { runners, ...extra })
  let sent = 0
  async function say(text: string, settings?: RunSettings) {
    if (sent === 0) await startThread(made.service, text, settings)
    else
      await made.service.send({
        documentId: DOC,
        id: ID,
        author: 'sskyt',
        message: { text },
        settings
      })
    sent += 1
    await settle(made.notifications, sent)
  }
  /** What the thread's lines say, and which CLI wrote each. */
  const lines = () =>
    (made.app.lines.get(ID) ?? []).map((line) => ({
      cli: line.cli,
      text: conversationText([JSON.parse(line.raw)])
    }))
  return { ...made, say, lines }
}

const MODELS: Record<'codex' | 'agy', string> = { codex: 'gpt-2', agy: 'gemini-2-flash' }
/** How each stand-in was told its model. */
const TOLD = { codex: 'gpt-2', agy: 'gemini-2-flash-low' }

describe.each(['codex', 'agy'] as const)('a thread on %s', (cli) => {
  const settings = { cli, model: MODELS[cli], effort: 'low' }

  test('says and records what the agent does, and what it used', async () => {
    const { app, say, lines, notifications } = conversation()
    await say('hello', settings)
    expect(lines()).toEqual([
      { cli, text: 'Person: hello' },
      { cli, text: `Agent: ${TOLD[cli]} heard: hello` }
    ])
    expect(notifications.find((n) => n.method === 'run.started')?.params).toMatchObject({ cli })
    const record = app.threads.get(ID)
    expect(record).toMatchObject({ cli, settings, state: 'complete' })
    expect(record?.usage).toMatchObject({ inputTokens: 10, outputTokens: 5, contextWindow: 1000 })
  })

  test('asks before a tool, and tells the agent why it was refused', async () => {
    const refused = conversation({ permissionTimeoutMs: 1 })
    await refused.say('use the tool', settings)
    const texts = refused.lines().map((line) => line.text)
    expect(texts).toContain('Agent called mcp__openpencil__eval: {"code":"1"}')
    // The reason stands as the call's result, and the agent went on after hearing it.
    const why = texts.find((text) => text.startsWith('It failed: '))?.slice('It failed: '.length)
    expect(why).toContain('eval')
    expect(texts.at(-1)).toContain(why ?? 'no reason')

    const allowed = conversation()
    const answered = new Set<string>()
    const timer = setInterval(() => {
      for (const n of allowed.notifications) {
        if (n.method !== 'permission.request' || answered.has(n.params.requestId)) continue
        const { requestId } = n.params
        answered.add(requestId)
        allowed.service.respondPermission({ requestId, behavior: 'allow', remember: 'thread' })
      }
    }, 2)
    await allowed.say('use the tool', settings)
    clearInterval(timer)
    expect(allowed.lines().map((line) => line.text)).toContain('Result: 1')
  })

  test('goes on from what another CLI said, and hands it on', async () => {
    const { say, lines, inputs, app } = conversation()
    await say('remember mango')
    await say('which?', settings)
    // The other CLI has the conversation as words, before the message.
    const answer = lines().at(-1)
    expect(answer?.cli).toBe(cli)
    expect(answer?.text).toContain('Person: remember mango')
    expect(answer?.text).toContain('Agent: Done: the button is blue.')
    expect(answer?.text).toEndWith('which?')
    // Back on Claude Code, which resumes from the lines whoever wrote them, on its own model.
    await say('and now?', { cli: 'claude' })
    expect(inputs.at(-1)).toMatchObject({ resume: true, model: 'scripted-large' })
    const loaded = await inputs.at(-1)?.transcript.load()
    expect(conversationText(loaded ?? [])).toContain('Person: which?')
    expect(app.threads.get(ID)?.settings).toEqual({ cli: 'claude' })
  })
})

test('a long conversation on another CLI is summarized, and goes on from the summary', async () => {
  const { say, lines } = conversation({ compactOverBytes: 1 })
  await say('hello', { cli: 'codex', model: 'gpt-2' })
  const texts = lines().map((line) => line.text)
  // The stand-in's summary is what it was asked, which nobody sees as the agent's words.
  expect(texts.at(-1)).toStartWith('Person: gpt-2 heard: Write a summary')
  await say('next', { cli: 'codex', model: 'gpt-2' })
  const heard = lines().find((line) => line.text.endsWith('next') && line.text.startsWith('Agent'))
  expect(heard?.text).toContain('heard: Write a summary')
  expect(heard?.text).not.toContain('Person: hello')
})

test('a CLI this Companion does not run is refused before anything is written', async () => {
  const { app, service } = setup()
  await expect(startThread(service, 'hello', { cli: 'agy' })).rejects.toThrow()
  expect(app.threads.has(ID)).toBe(false)
})

test('each CLI’s limits are its own', async () => {
  const { say, notifications, service } = conversation()
  await say('hello', { cli: 'codex', model: 'gpt-2' })
  const [limit] = service.limits()
  expect(limit?.params).toEqual({
    cli: 'codex',
    window: '5h',
    status: 'allowed',
    utilization: 0.4,
    resetsAt: new Date(1_800_000_000_000).toISOString()
  })
  expect(notifications.some((n) => n.method === 'rateLimit')).toBe(true)
})

describe('the models they offer', () => {
  test("Codex's, its default first, without hidden ones or efforts it hands work on with", async () => {
    expect(await runners.codex.models()).toEqual([
      {
        id: 'gpt-2',
        label: 'GPT-2',
        description: 'The strongest',
        aliases: [],
        efforts: ['low', 'medium'],
        defaultEffort: 'medium'
      },
      { id: 'gpt-1-mini', label: 'GPT-1 mini', aliases: [], efforts: [] }
    ])
  })

  test("Antigravity's, one for all its efforts", async () => {
    expect(await runners.agy.models()).toEqual([
      {
        id: 'gemini-2-flash',
        label: 'Gemini Flash',
        aliases: [],
        efforts: ['low', 'high'],
        defaultEffort: 'low'
      },
      { id: 'gemini-1', label: 'Gemini One', aliases: [], efforts: [] }
    ])
    expect(agyModelsIn('Fetching…\nx-orchestrator\tHands work on\n')).toEqual([])
  })
})

test('Antigravity’s tools go by the names the permissions know', () => {
  expect(agyTool({ name: 'read_file', rawInput: { Path: '/a', Offset: 2 } })).toEqual({
    name: 'Read',
    input: { file_path: '/a', Offset: 2 }
  })
  expect(agyTool({ name: 'run_command', rawInput: { Command: 'ls' } }).name).toBe('run_command')
})

test('a call let through only in other words is refused with them', () => {
  const allow = (input?: Record<string, unknown>) => ({ behavior: 'allow' as const, input })
  expect(asWritten(allow({ url: 'https://a.b/' }), { url: 'https://a.b' })).toEqual({
    behavior: 'allow'
  })
  expect(asWritten(allow({ url: 'http://files/' }), { url: 'file:///x' })).toMatchObject({
    behavior: 'deny'
  })
})

test('a window Codex names by another length is left out', () => {
  const window = { usedPercent: 100, windowDurationMins: 60, resetsAt: null }
  const week = { ...window, windowDurationMins: 10_080 }
  expect(codexLimits({ rateLimits: { primary: window, secondary: week } })).toEqual([
    { window: '7d', status: 'rejected', utilization: 1 }
  ])
})

test('the history leaves out what came before a summary, and shortens long results', () => {
  const line = (type: string, content: unknown) => ({ type, message: { content } })
  const text = conversationText([
    line('user', 'before'),
    { type: 'system', subtype: 'compact_boundary' },
    line('user', [{ type: 'text', text: 'summary' }, { type: 'image' }]),
    line('assistant', [{ type: 'thinking', thinking: 'hm' }]),
    line('user', [{ type: 'tool_result', content: 'x'.repeat(5000) }])
  ])
  expect(text).not.toContain('before')
  expect(text).toStartWith('Person: summary\n\nPerson: [image]\n\nResult: xxx')
  expect(text.length).toBeLessThan(1000)
})

describe('what a thread’s Codex goes without', () => {
  const list = (...names: string[]) => names.map((name) => `${name}   stable   true`).join('\n')

  test('names only the features this version knows, which it would not start with otherwise', () => {
    const { args, noFiles } = codexLimitsFor(
      list('shell_tool', 'unified_exec', 'hooks', 'view_image', 'new_thing')
    )
    expect(args.filter((arg) => arg !== '--disable')).toEqual([
      'shell_tool',
      'unified_exec',
      'hooks',
      'view_image'
    ])
    expect(noFiles).toBe(false)
  })

  test('one that cannot turn its picture tool off (0.146) gets no files to open', () => {
    const { args, noFiles } = codexLimitsFor(list('shell_tool', 'unified_exec', 'hooks'))
    expect(args).not.toContain('view_image')
    expect(noFiles).toBe(true)
  })

  test('never leaves a shell on: an unknown name stops Codex instead', () => {
    expect(codexLimitsFor(list('shell_tool', 'hooks')).args).toContain('unified_exec')
    expect(codexLimitsFor(null).args).toContain('view_image')
  })
})
