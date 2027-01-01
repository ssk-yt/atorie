import { tmpdir } from 'node:os'

import {
  BROWSER_SERVER,
  UNUSED_BROWSER_TOOLS,
  withoutBrowserSettings
} from '#threads/browser/browsers'
import type { WSLCLI } from '#threads/clis/wsl'
import type { ModelOption } from '#threads/protocol/schema'
import { pluginPath } from '#threads/threads/skills'
import {
  query,
  type EffortLevel,
  type Options,
  type SDKMessage,
  type SDKUserMessage,
  type SessionStore
} from '@anthropic-ai/claude-agent-sdk'
import * as v from 'valibot'

import { errorMessage } from '@open-pencil/std/errors'

import { claudeInWSL } from './claude-wsl'
import { createInbox } from './inbox'
import type {
  RateLimitReport,
  Runner,
  RunEvents,
  RunnerSession,
  RunResult,
  RunUsage,
  SessionOptions,
  TurnInput
} from './types'

/** Built-in tools a thread's agent may use; `canUseTool` keeps them in its working folder (03 §1.5). */
const BUILT_IN_TOOLS = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Skill', 'Artifact']
/** Never given: delegation goes through other threads, not subagents (02 §2.9). */
const NEVER = ['Agent', 'Task', 'Bash', 'WebFetch', 'WebSearch']
/** They come with `Artifact`, which a thread's agent has to read a page with and nothing else. */
NEVER.push('ArtifactComments', 'ArtifactData', 'ArtifactCheck')
/** The tool whose layers the canvas draws while the agent still writes them. */
const DRAFTED_TOOL = 'mcp__openpencil__render'
/** What a tool's result summary keeps of its text. */
const SUMMARY_LENGTH = 160

const SDK_PERMISSION_MODE = { auto: 'default', ask: 'default', plan: 'plan' } as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) =>
      isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? block.text : ''
    )
    .join('')
}

/** The CLI says when it starts summarizing the conversation, and how that went. */
function reportCompaction(message: SDKMessage, events: RunEvents) {
  if (message.type !== 'system' || message.subtype !== 'status') return
  if (message.status === 'compacting') events.compacting(true)
  else if (message.compact_result) events.compacting(false)
}

/** The calls whose arguments a message is writing, by their place in it. */
export type WritingCalls = Map<unknown, { id: string; name: string }>

/** Passes on a `render` call's arguments as they are written; other tools show nothing of theirs. */
function reportToolInput(event: Record<string, unknown>, writing: WritingCalls, events: RunEvents) {
  if (event.type === 'message_start') writing.clear()
  const block = event.content_block
  if (event.type === 'content_block_start' && isRecord(block) && block.type === 'tool_use') {
    const { id, name } = block
    if (typeof id === 'string' && name === DRAFTED_TOOL) writing.set(event.index, { id, name })
  }
  const call = writing.get(event.index)
  if (!call || event.type !== 'content_block_delta' || !isRecord(event.delta)) return
  const { type, partial_json: text } = event.delta
  if (type === 'input_json_delta' && typeof text === 'string' && text !== '')
    events.toolInput(call.id, call.name, text)
}

export function reportMessage(message: SDKMessage, events: RunEvents, writing: WritingCalls) {
  if (message.type === 'stream_event') {
    const event: unknown = message.event
    if (isRecord(event)) reportToolInput(event, writing, events)
    if (!isRecord(event) || event.type !== 'content_block_delta' || !isRecord(event.delta)) return
    const id = message.uuid
    if (event.delta.type === 'text_delta' && typeof event.delta.text === 'string')
      events.delta(id, 'text', event.delta.text)
    if (event.delta.type === 'thinking_delta' && typeof event.delta.thinking === 'string') {
      events.delta(id, 'thinking', event.delta.thinking)
    }
    return
  }
  if (message.type === 'assistant') {
    for (const block of message.message.content) {
      if (block.type === 'tool_use') events.toolCalled(block.id, block.name, block.input)
    }
    return
  }
  if (message.type === 'user' && Array.isArray(message.message.content)) {
    for (const block of message.message.content) {
      if (!isRecord(block) || block.type !== 'tool_result' || typeof block.tool_use_id !== 'string')
        continue
      events.toolResult(
        block.tool_use_id,
        block.is_error !== true,
        textOf(block.content).slice(0, SUMMARY_LENGTH)
      )
    }
  }
}

const num = (value: unknown) => (typeof value === 'number' ? value : 0)

/**
 * The context after an assistant message: everything it read, cached or not, and what it wrote; or
 * after the CLI summarized the conversation, what is left of it.
 */
function contextOf(message: SDKMessage): number | null {
  if (message.type === 'system' && message.subtype === 'compact_boundary')
    return message.compact_metadata.post_tokens ?? null
  if (message.type !== 'assistant') return null
  const usage: unknown = message.message.usage
  if (!isRecord(usage)) return null
  return (
    num(usage.input_tokens) +
    num(usage.cache_read_input_tokens) +
    num(usage.cache_creation_input_tokens) +
    num(usage.output_tokens)
  )
}

/**
 * The run's totals from its result, with the context the last turn left. The CLI gives the cost
 * since it started; `spent` is what it had given before this run.
 */
function usageOf(message: SDKMessage, contextUsed: number, spent: number): RunUsage | null {
  if (message.type !== 'result') return null
  const usage: Record<string, unknown> = isRecord(message.usage) ? message.usage : {}
  let contextWindow = 0
  for (const model of Object.values(message.modelUsage))
    contextWindow = Math.max(contextWindow, model.contextWindow)
  return {
    inputTokens:
      num(usage.input_tokens) +
      num(usage.cache_read_input_tokens) +
      num(usage.cache_creation_input_tokens),
    outputTokens: num(usage.output_tokens),
    costUsd: Math.max(0, message.total_cost_usd - spent),
    contextUsed,
    contextWindow
  }
}

/** Has the SDK run the Claude Code inside WSL, `executable`, or its own. */
function runWith(options: Options, executable?: string, wsl?: WSLCLI | null) {
  if (wsl) {
    options.pathToClaudeCodeExecutable = wsl.path
    options.spawnClaudeCodeProcess = claudeInWSL(wsl)
  } else if (executable) options.pathToClaudeCodeExecutable = executable
}

/**
 * The models Claude Code offers this login, newest first, each once: the CLI lists a model under
 * its alias (`opus`) and again under its ID, and `default` repeats one of them.
 */
async function claudeModels(executable?: string, wsl?: WSLCLI | null): Promise<ModelOption[]> {
  const abort = new AbortController()
  const closed = new Promise<void>((resolve) => {
    abort.signal.addEventListener('abort', () => resolve(), { once: true })
  })
  // A session that never sends a message: it only answers what the CLI offers.
  async function* idle(): AsyncGenerator<SDKUserMessage> {
    await closed
    yield* []
  }
  const options: Options = {
    abortController: abort,
    settingSources: [],
    strictMcpConfig: true,
    settings: { disableClaudeAiConnectors: true },
    cwd: wsl ? '/tmp' : tmpdir()
  }
  runWith(options, executable, wsl)
  const session = query({ prompt: idle(), options })
  try {
    const listed = await session.supportedModels()
    const byId = new Map<string, ModelOption>()
    for (const model of listed) {
      if (model.value === 'default') continue
      const id = model.resolvedModel ?? model.value
      const efforts = model.supportedEffortLevels ?? []
      const known = byId.get(id)
      if (known) {
        if (model.value !== id && !known.aliases.includes(model.value))
          known.aliases.push(model.value)
        continue
      }
      const option: ModelOption = {
        id,
        label: model.displayName,
        aliases: model.value === id ? [] : [model.value],
        efforts
      }
      if (model.description) option.description = model.description.slice(0, 300)
      if (efforts.includes('medium')) option.defaultEffort = 'medium'
      byId.set(id, option)
    }
    return [...byId.values()]
  } finally {
    abort.abort()
  }
}

const EFFORTS = new Set<string>(['low', 'medium', 'high', 'xhigh', 'max'])
const isEffort = (value: string): value is EffortLevel => EFFORTS.has(value)

/** The CLI's names for its usage limits, as the left panel names them (03 §2.6 `rateLimit`). */
const LIMIT_WINDOWS: Record<string, string> = {
  five_hour: '5h',
  seven_day: '7d',
  seven_day_opus: '7d:opus',
  seven_day_sonnet: '7d:sonnet'
}

/**
 * Each window of an untyped `unifiedWindows` the CLI sends beside the typed fields: every limit
 * with its use, where the typed fields name only the one that changed.
 */
const unifiedWindowsSchema = v.record(
  v.string(),
  v.object({
    utilization: v.optional(v.number()),
    resetsAt: v.optional(v.number()),
    status: v.optional(v.picklist(['allowed', 'allowed_warning', 'rejected']))
  })
)

/** The usage limits a `rate_limit_event` reports, as the left panel names them. */
export function rateLimitsOf(message: SDKMessage): RateLimitReport[] {
  if (message.type !== 'rate_limit_event') return []
  const info = message.rate_limit_info
  const reports = new Map<string, RateLimitReport>()
  const add = (
    type: string,
    limit: { status?: RateLimitReport['status']; utilization?: number; resetsAt?: number }
  ) => {
    const window = LIMIT_WINDOWS[type]
    if (!window) return
    const report: RateLimitReport = { window, status: limit.status ?? 'allowed' }
    if (limit.utilization !== undefined) report.utilization = limit.utilization
    // The CLI says seconds since the epoch.
    if (limit.resetsAt !== undefined) report.resetsAt = limit.resetsAt * 1000
    reports.set(window, { ...reports.get(window), ...report })
  }
  const unified = v.safeParse(unifiedWindowsSchema, Reflect.get(info, 'unifiedWindows'))
  if (unified.success) for (const [type, limit] of Object.entries(unified.output)) add(type, limit)
  if (info.rateLimitType) add(info.rateLimitType, info)
  return [...reports.values()]
}

/** The SDK options for a thread's process: its session, its tools, and its MCP server. */
function queryOptions(
  input: SessionOptions,
  store: SessionStore,
  abort: AbortController,
  executable?: string
): Options {
  const options: Options = {
    abortController: abort,
    cwd: input.cwd,
    sessionStore: store,
    // Each line as it is written: kept back to the turn's end, they would all be lost together
    // with an app that closes meanwhile, and other machines would see none of it.
    sessionStoreFlush: 'eager',
    settingSources: [],
    // Only the OpenPencil server and the thread's browser: the person's own claude.ai connectors never reach a thread's
    // agent (03 §1.5), and connecting to them held each next turn for seconds.
    strictMcpConfig: true,
    settings: { disableClaudeAiConnectors: true },
    includePartialMessages: true,
    // Atorie's own skills, and only those the agent turns on (04 §3.3).
    plugins: [
      {
        type: 'local',
        path: input.wsl?.pathOf(pluginPath()) ?? pluginPath(),
        skipMcpDiscovery: true
      }
    ],
    skills: input.skills,
    // Not recorded in the session: a resumed conversation would keep the instructions it began
    // with, whatever was saved since (04 §3.3).
    systemPrompt: {
      type: 'preset',
      preset: 'claude_code',
      append: input.instructions,
      snapshot: false
    },
    tools: BUILT_IN_TOOLS,
    allowedTools: input.allowedTools,
    disallowedTools: input.browser ? [...NEVER, ...UNUSED_BROWSER_TOOLS] : NEVER,
    env: {
      ...withoutBrowserSettings(process.env),
      // Reads the claude.ai artifacts a person links, with their own login; off by default in the
      // SDK. A CLI too old to know it goes without the tool.
      CLAUDE_CODE_ARTIFACT: '1',
      CLAUDE_CODE_ARTIFACT_COMMENTS: '0'
    },
    permissionMode: SDK_PERMISSION_MODE[input.mode],
    // Everything else comes here: the mode's rule, or a permission box for the person.
    canUseTool: async (toolName, toolInput, context) => {
      const decision = await input.canUseTool(toolName, toolInput, {
        signal: context.signal,
        toolUseID: context.toolUseID
      })
      return decision.behavior === 'allow'
        ? { behavior: 'allow', updatedInput: decision.input ?? toolInput }
        : { behavior: 'deny', message: decision.message }
    },
    maxTurns: input.maxTurns
  }
  if (input.resume) options.resume = input.sessionId
  else options.sessionId = input.sessionId
  if (input.model) options.model = input.model
  if (input.effort && isEffort(input.effort)) options.effort = input.effort
  options.mcpServers = {}
  if (input.mcp)
    options.mcpServers.openpencil =
      'url' in input.mcp ? { type: 'http', ...input.mcp } : { type: 'stdio', ...input.mcp }
  if (input.browser) options.mcpServers[BROWSER_SERVER] = { type: 'stdio', ...input.browser }
  runWith(options, executable, input.wsl)
  return options
}

/** One turn's text and images as the SDK's user message. */
function userMessage(
  sessionId: string,
  uuid: SDKUserMessage['uuid'],
  turn: TurnInput
): SDKUserMessage {
  const content = [
    ...turn.images.map((image) => ({
      type: 'image' as const,
      source: {
        type: 'base64' as const,
        media_type: image.mediaType as 'image/png',
        data: image.data
      }
    })),
    { type: 'text' as const, text: turn.prompt }
  ]
  return {
    type: 'user',
    message: { role: 'user', content },
    parent_tool_use_id: null,
    session_id: sessionId,
    uuid
  }
}

/**
 * Whether a result ends the turn sent as `sent`. Claude Code may run a turn nobody sent, as when
 * work it moved to the background ends; taken for the end of the person's turn, all that follows
 * would count as written after it. A CLI that does not say what it answers is taken at its word.
 */
export function endsTurn(
  message: {
    user_message_uuid?: string
    user_message_uuids?: string[]
    origin?: { kind: string }
  },
  sent: string
): boolean {
  const answered =
    message.user_message_uuids ?? (message.user_message_uuid ? [message.user_message_uuid] : null)
  return answered ? answered.includes(sent) : message.origin?.kind !== 'task-notification'
}

function resultOf(message: SDKMessage, interrupted: boolean): RunResult | null {
  if (message.type !== 'result') return null
  if (interrupted) return { result: 'interrupted' }
  if (message.subtype === 'success') return { result: 'success' }
  if (message.subtype === 'error_max_turns') return { result: 'maxTurns' }
  return { result: 'error', error: message.subtype }
}

/**
 * A thread's Claude Code process (02 §2.2): started once, it takes a message per turn through the
 * SDK's streaming input, and stays until closed, so the next message needs no start-up.
 */
function claudeSession(options: SessionOptions, executable?: string): RunnerSession {
  const abort = new AbortController()
  const inbox = createInbox<SDKUserMessage>()
  const store: SessionStore = {
    append: (_key, entries) => options.transcript.append(entries),
    load: () => options.transcript.load()
  }
  const stream = query({
    prompt: inbox.read(),
    options: queryOptions(options, store, abort, executable)
  })
  // Set by `send`, so typed here rather than narrowed from its first value.
  let turn = null as {
    finish(result: RunResult): void
    interrupted: boolean
    sent: string
  } | null
  const writing: WritingCalls = new Map()
  let contextUsed = 0
  let spent = 0
  const finish = (result: RunResult) => {
    const current = turn
    turn = null
    current?.finish(result)
  }
  const ended = (async () => {
    try {
      for await (const message of stream) {
        reportMessage(message, options.events, writing)
        reportCompaction(message, options.events)
        for (const limit of rateLimitsOf(message)) options.events.rateLimit(limit)
        contextUsed = contextOf(message) ?? contextUsed
        const usage = usageOf(message, contextUsed, spent)
        if (usage) options.events.usage(usage)
        if (message.type === 'result') spent = message.total_cost_usd
        const result = resultOf(message, turn?.interrupted ?? false)
        const ours =
          !turn || turn.interrupted || message.type !== 'result' || endsTurn(message, turn.sent)
        if (result && ours) finish(result)
      }
    } catch (error) {
      if (!abort.signal.aborted) finish({ result: 'error', error: errorMessage(error) })
    } finally {
      finish(
        turn?.interrupted || abort.signal.aborted
          ? { result: 'interrupted' }
          : { result: 'error', error: 'Claude Code ended before the turn did' }
      )
    }
  })()
  return {
    send(next) {
      if (turn) throw new Error('A turn is already running in this session')
      const sent = crypto.randomUUID()
      const done = new Promise<RunResult>((resolve) => {
        turn = { finish: resolve, interrupted: false, sent }
      })
      inbox.push(userMessage(options.sessionId, sent, next))
      return {
        done,
        async interrupt() {
          if (turn) turn.interrupted = true
          await stream.interrupt().catch(() => abort.abort())
        }
      }
    },
    setModel: (model) => stream.setModel(model),
    setMode: (mode) => stream.setPermissionMode(SDK_PERMISSION_MODE[mode]),
    async close() {
      inbox.close()
      abort.abort()
      await ended
    },
    ended
  }
}

/**
 * Runs a thread's turns with the user's own Claude Code through the Agent SDK (03 §3.2). The
 * session goes to the shared transcript through `sessionStore`, so another machine can resume it;
 * filesystem settings stay unread, so the user's own CLAUDE.md and hooks do not reach the agent.
 */
export function claudeRunner(options: { executable?: string } = {}): Runner {
  return {
    models: (wsl) => claudeModels(options.executable, wsl),
    open: (session) => claudeSession(session, options.executable)
  }
}
