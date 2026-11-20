import { tmpdir } from 'node:os'

import type { ModelOption } from '#threads/protocol/schema'
import {
  query,
  type EffortLevel,
  type Options,
  type SDKMessage,
  type SDKUserMessage,
  type SessionStore
} from '@anthropic-ai/claude-agent-sdk'

import type { Runner, RunEvents, RunInput, RunResult, RunUsage } from './types'

/** Built-in tools a thread's agent may use; `canUseTool` keeps them in its working folder (03 §1.5). */
const BUILT_IN_TOOLS = ['Read', 'Write', 'Edit', 'Glob', 'Grep']
/** Never given: delegation goes through other threads, not subagents (02 §2.9). */
const NEVER = ['Agent', 'Task', 'Bash', 'WebFetch', 'WebSearch']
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

function reportMessage(message: SDKMessage, events: RunEvents) {
  if (message.type === 'stream_event') {
    const event: unknown = message.event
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

/** The context after an assistant message: everything it read, cached or not, and what it wrote. */
function contextOf(message: SDKMessage): number | null {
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

/** The run's totals from its result, with the context the last turn left. */
function usageOf(message: SDKMessage, contextUsed: number): RunUsage | null {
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
    costUsd: message.total_cost_usd,
    contextUsed,
    contextWindow
  }
}

/**
 * The models Claude Code offers this login, newest first, each once: the CLI lists a model under
 * its alias (`opus`) and again under its ID, and `default` repeats one of them.
 */
async function claudeModels(executable?: string): Promise<ModelOption[]> {
  const abort = new AbortController()
  const closed = new Promise<void>((resolve) => {
    abort.signal.addEventListener('abort', () => resolve(), { once: true })
  })
  // A session that never sends a message: it only answers what the CLI offers.
  async function* idle(): AsyncGenerator<SDKUserMessage> {
    await closed
    yield* []
  }
  const options: Options = { abortController: abort, settingSources: [], cwd: tmpdir() }
  if (executable) options.pathToClaudeCodeExecutable = executable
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
      byId.set(id, {
        id,
        label: model.displayName,
        aliases: model.value === id ? [] : [model.value],
        efforts,
        ...(efforts.includes('medium') ? { defaultEffort: 'medium' } : {})
      })
    }
    return [...byId.values()]
  } finally {
    abort.abort()
  }
}

const EFFORTS = new Set<string>(['low', 'medium', 'high', 'xhigh', 'max'])
const isEffort = (value: string): value is EffortLevel => EFFORTS.has(value)

/** The SDK options for one turn: the thread's session, its tools, and its MCP server. */
function queryOptions(
  input: RunInput,
  store: SessionStore,
  abort: AbortController,
  executable?: string
): Options {
  const options: Options = {
    abortController: abort,
    cwd: input.cwd,
    sessionStore: store,
    settingSources: [],
    includePartialMessages: true,
    systemPrompt: { type: 'preset', preset: 'claude_code', append: input.instructions },
    tools: BUILT_IN_TOOLS,
    allowedTools: input.allowedTools,
    disallowedTools: NEVER,
    permissionMode: SDK_PERMISSION_MODE[input.mode],
    // Everything else comes here: the mode's rule, or a permission box for the person.
    canUseTool: async (toolName, toolInput, context) => {
      const decision = await input.canUseTool(toolName, toolInput, {
        signal: context.signal,
        toolUseID: context.toolUseID
      })
      return decision.behavior === 'allow'
        ? { behavior: 'allow', updatedInput: toolInput }
        : { behavior: 'deny', message: decision.message }
    },
    maxTurns: input.maxTurns
  }
  if (input.resume) options.resume = input.sessionId
  else options.sessionId = input.sessionId
  if (input.model) options.model = input.model
  if (input.effort && isEffort(input.effort)) options.effort = input.effort
  if (input.mcp)
    options.mcpServers = {
      openpencil: { type: 'http', url: input.mcp.url, headers: input.mcp.headers }
    }
  if (executable) options.pathToClaudeCodeExecutable = executable
  return options
}

/**
 * Runs a thread's turn with the user's own Claude Code through the Agent SDK (03 §3.2). The
 * session goes to the shared transcript through `sessionStore`, so another machine can resume it;
 * filesystem settings stay unread, so the user's own CLAUDE.md and hooks do not reach the agent.
 */
export function claudeRunner(options: { executable?: string } = {}): Runner {
  return {
    models: () => claudeModels(options.executable),
    start(input: RunInput, events: RunEvents) {
      const abort = new AbortController()
      const store: SessionStore = {
        append: (_key, entries) => input.transcript.append(entries),
        load: () => input.transcript.load()
      }
      const content = [
        ...input.images.map((image) => ({
          type: 'image' as const,
          source: {
            type: 'base64' as const,
            media_type: image.mediaType as 'image/png',
            data: image.data
          }
        })),
        { type: 'text' as const, text: input.prompt }
      ]
      async function* prompt(): AsyncGenerator<SDKUserMessage> {
        yield {
          type: 'user',
          message: { role: 'user', content },
          parent_tool_use_id: null,
          session_id: input.sessionId
        }
      }
      const stream = query({
        prompt: prompt(),
        options: queryOptions(input, store, abort, options.executable)
      })
      const done = (async (): Promise<RunResult> => {
        try {
          let contextUsed = 0
          for await (const message of stream) {
            reportMessage(message, events)
            contextUsed = contextOf(message) ?? contextUsed
            const usage = usageOf(message, contextUsed)
            if (usage) events.usage(usage)
            if (message.type === 'result') {
              if (message.subtype === 'success') return { result: 'success' }
              if (message.subtype === 'error_max_turns') return { result: 'maxTurns' }
              return { result: 'error', error: message.subtype }
            }
          }
          return abort.signal.aborted
            ? { result: 'interrupted' }
            : { result: 'error', error: 'The run ended without a result' }
        } catch (error) {
          if (abort.signal.aborted) return { result: 'interrupted' }
          return { result: 'error', error: error instanceof Error ? error.message : String(error) }
        }
      })()
      return {
        done,
        async interrupt() {
          await stream.interrupt().catch(() => abort.abort())
        }
      }
    }
  }
}
