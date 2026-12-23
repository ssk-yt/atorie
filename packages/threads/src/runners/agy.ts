import { BROWSER_SERVER, type LocalServer } from '#threads/browser/browsers'
import { output } from '#threads/clis/find'
import { cliStart } from '#threads/clis/start'
import type { ModelOption } from '#threads/protocol/schema'
import * as v from 'valibot'

import { startChildRPC } from './child-rpc'
import {
  asWritten,
  cliSession,
  instructionsWithSkills,
  type CLIDriver,
  type DriverContext
} from './cli-session'
import type { ResultPart } from './session-log'
import type { Runner, RunResult, SessionOptions, TurnInput } from './types'

/** How many times in a turn the agent is told why a call was refused, and to go on. */
const MAX_REFUSALS = 10
/** The efforts an Antigravity model's name ends with, weakest first. */
const EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max']
const EFFORT_SUFFIX = new RegExp(`-(${EFFORTS.join('|')})$`)

const sessionSchema = v.object({ sessionId: v.string() })
const tokensSchema = v.optional(v.number(), 0)
const promptSchema = v.object({
  stopReason: v.string(),
  usage: v.optional(
    v.nullable(
      v.object({
        inputTokens: tokensSchema,
        outputTokens: tokensSchema,
        cachedReadTokens: tokensSchema
      })
    )
  )
})
const inputSchema = v.record(v.string(), v.unknown())
const partSchema = v.looseObject({
  type: v.string(),
  content: v.optional(v.looseObject({ type: v.string() }))
})
const callSchema = v.object({
  toolCallId: v.string(),
  name: v.optional(v.string()),
  status: v.optional(v.string()),
  /** Only where it changed, as everything but the ID. */
  rawInput: v.optional(inputSchema),
  rawOutput: v.optional(v.unknown()),
  content: v.optional(v.nullable(v.array(partSchema)))
})
const saidSchema = v.object({
  content: v.object({ type: v.string(), text: v.optional(v.string(), '') }),
  messageId: v.optional(v.string(), 'message')
})
const updateSchema = v.object({
  update: v.variant('sessionUpdate', [
    v.object({ sessionUpdate: v.literal('agent_message_chunk'), ...saidSchema.entries }),
    v.object({ sessionUpdate: v.literal('agent_thought_chunk'), ...saidSchema.entries }),
    v.object({ sessionUpdate: v.literal('tool_call'), ...callSchema.entries }),
    v.object({ sessionUpdate: v.literal('tool_call_update'), ...callSchema.entries }),
    v.object({ sessionUpdate: v.literal('usage_update'), used: v.number(), size: v.number() })
  ])
})
const permissionSchema = v.object({
  toolCall: callSchema,
  options: v.array(v.object({ optionId: v.string(), kind: v.string() }))
})
type Call = v.InferOutput<typeof callSchema>

/**
 * The models `agy models` lists, a line each: an ID that ends with its effort, a tab, and a name.
 * One model with its efforts here, as the composer offers them.
 */
export function agyModelsIn(text: string): ModelOption[] {
  const models = new Map<string, ModelOption>()
  for (const line of text.split('\n')) {
    const [id, name] = line.trim().split('\t')
    // An orchestrator hands the work to agents of its own, which a thread's agent never does.
    if (!id || !name || id.includes('orchestrator')) continue
    const effort = EFFORT_SUFFIX.exec(id)?.[1]
    const base = id.replace(EFFORT_SUFFIX, '')
    const label = effort ? name.replace(/\s*\([^()]*\)$/, '') : name
    const model = models.get(base) ?? { id: base, label, aliases: [], efforts: [] }
    if (effort) model.efforts.push(effort)
    models.set(base, model)
  }
  for (const model of models.values()) {
    model.efforts.sort((a, b) => EFFORTS.indexOf(a) - EFFORTS.indexOf(b))
    const usual = model.efforts.includes('medium') ? 'medium' : model.efforts.at(0)
    if (usual) model.defaultEffort = usual
  }
  return [...models.values()]
}

/** A tool as the threads name it, whose permissions they decide by Claude Code's names. */
export function agyTool(call: Pick<Call, 'name' | 'rawInput'>) {
  const { name = 'unknown', rawInput = {} } = call
  if (name === 'call_mcp_tool') {
    const input = v.safeParse(inputSchema, rawInput.Arguments)
    return {
      name: `mcp__${String(rawInput.ServerName)}__${String(rawInput.ToolName)}`,
      input: input.success ? input.output : {}
    }
  }
  const file = { read_file: 'Read', write_file: 'Write', edit_file: 'Edit' }[name]
  if (!file) return { name, input: rawInput }
  const { Path, ...rest } = rawInput
  return { name: file, input: { file_path: Path, ...rest } }
}

/** It reads how each MCP tool is called from a file of its own first, which is no news to anyone. */
const readsToolFile = (call: Call) =>
  call.name === 'read_file' &&
  typeof call.rawInput?.Path === 'string' &&
  /[\\/]antigravity-cli[\\/]mcp[\\/]/.test(call.rawInput.Path)

function resultParts(call: Call): ResultPart[] {
  const parts = (call.content ?? []).flatMap(({ content }): ResultPart[] => {
    if (content?.type === 'text' && typeof content.text === 'string')
      return [{ type: 'text', text: content.text }]
    if (content?.type === 'image' && typeof content.data === 'string') {
      const mediaType = typeof content.mimeType === 'string' ? content.mimeType : 'image/png'
      return [{ type: 'image', data: content.data, mediaType }]
    }
    return []
  })
  if (parts.length > 0) return parts
  return typeof call.rawOutput === 'string' ? [{ type: 'text', text: call.rawOutput }] : []
}

function mcpServers(options: SessionOptions) {
  const pairs = (record: Record<string, string>) =>
    Object.entries(record).map(([name, value]) => ({ name, value }))
  const local = (name: string, { command, args, env }: LocalServer) => ({
    name,
    command,
    args,
    env: pairs(env)
  })
  const servers: object[] = []
  if (options.mcp && 'url' in options.mcp) {
    const { url, headers } = options.mcp
    servers.push({ type: 'http', name: 'openpencil', url, headers: pairs(headers) })
  } else if (options.mcp) servers.push(local('openpencil', options.mcp))
  if (options.browser) servers.push(local(BROWSER_SERVER, options.browser))
  return servers
}

async function agyDriver(
  { options, log, chosen, step }: DriverContext,
  executable?: string
): Promise<CLIDriver> {
  let sessionId = ''
  let model = ''
  let saying = { id: '', text: '' }
  let context = { used: 0, size: 0 }
  /** The person's word to stop the turn going now. */
  let stopping = new AbortController()
  /** Calls under way, as last heard of. */
  const calls = new Map<string, Call>()
  /** Why calls were refused, by call, until each ends as Antigravity's own words say. */
  const refused = new Map<string, string>()
  /** The same, until the agent goes on after it. */
  let refusals: string[] = []
  const stop = new AbortController()

  function flush() {
    log.said(saying.text)
    saying = { id: '', text: '' }
  }

  function toolChanged(call: Call) {
    if (readsToolFile(call)) return
    const known = calls.get(call.toolCallId)
    const now = { ...known, ...call }
    const { name, input } = agyTool(now)
    if (!known) {
      flush()
      log.called(call.toolCallId, name, input)
    }
    if (call.status !== 'completed' && call.status !== 'failed') {
      calls.set(call.toolCallId, now)
      return
    }
    calls.delete(call.toolCallId)
    const why = refused.get(call.toolCallId)
    refused.delete(call.toolCallId)
    log.finished({
      id: call.toolCallId,
      name,
      input,
      ok: call.status === 'completed',
      result: why ? [{ type: 'text', text: why }] : resultParts(now)
    })
  }

  function updated(params: unknown) {
    const parsed = v.safeParse(updateSchema, params)
    if (!parsed.success) return
    const { update } = parsed.output
    if (update.sessionUpdate === 'usage_update') {
      context = update
      step()
    } else if (update.sessionUpdate === 'tool_call') {
      refusals = []
      toolChanged(update)
    } else if (update.sessionUpdate === 'tool_call_update') toolChanged(update)
    else if (update.sessionUpdate === 'agent_thought_chunk')
      log.delta(update.messageId, 'thinking', update.content.text)
    else {
      refusals = []
      if (saying.id !== update.messageId) flush()
      saying = { id: update.messageId, text: saying.text + update.content.text }
      log.delta(update.messageId, 'text', update.content.text)
    }
  }

  async function permit(params: unknown) {
    const { toolCall, options: offered } = v.parse(permissionSchema, params)
    const { name, input } = agyTool({ ...calls.get(toolCall.toolCallId), ...toolCall })
    const decision = asWritten(
      await log.canUseTool(name, input, { signal: stop.signal, toolUseID: toolCall.toolCallId }),
      input
    )
    if (decision.behavior === 'deny') {
      refused.set(toolCall.toolCallId, decision.message)
      refusals.push(`${name}: ${decision.message}`)
    }
    // Once: the thread remembers what the person allowed for good.
    const kind = decision.behavior === 'allow' ? 'allow_once' : 'reject_once'
    const option = offered.find((candidate) => candidate.kind === kind)
    return {
      outcome: option
        ? { outcome: 'selected', optionId: option.optionId }
        : { outcome: 'cancelled' }
    }
  }

  const rpc = startChildRPC(
    cliStart('agy', ['acp'], { executable, wsl: options.wsl, cwd: options.cwd }),
    {
      notified: (method, params) => {
        if (method === 'session/update') updated(params)
      },
      async asked(method, params) {
        if (method === 'session/request_permission') return permit(params)
        throw new Error(`${method} is not available in a thread`)
      }
    }
  )
  void rpc.ended.then(() => stop.abort())

  try {
    await rpc.request('initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'atorie', version: '0.0.0' },
      clientCapabilities: {}
    })
    const started = await rpc.request('session/new', {
      cwd: options.cwd,
      mcpServers: mcpServers(options),
      _meta: { antigravity: { systemPrompt: { append: instructionsWithSkills(options) } } }
    })
    sessionId = v.parse(sessionSchema, started).sessionId
  } catch (error) {
    await rpc.close()
    throw error
  }

  /** The model and its effort are one name to Antigravity. */
  async function chooseModel() {
    if (!chosen.model) return
    const wanted = chosen.effort ? `${chosen.model}-${chosen.effort}` : chosen.model
    if (wanted === model) return
    await rpc.request('session/set_model', { sessionId, modelId: wanted })
    model = wanted
  }

  async function promptOnce(prompt: object[], used: { input: number; output: number }) {
    const answer = v.parse(promptSchema, await rpc.request('session/prompt', { sessionId, prompt }))
    flush()
    used.input += (answer.usage?.inputTokens ?? 0) + (answer.usage?.cachedReadTokens ?? 0)
    used.output += answer.usage?.outputTokens ?? 0
    return answer.stopReason
  }

  return {
    async prompt(turn: TurnInput): Promise<RunResult> {
      stopping = new AbortController()
      const { signal } = stopping
      refusals = []
      await chooseModel()
      const used = { input: 0, output: 0 }
      let prompt: object[] = [
        ...turn.images.map((image) => ({
          type: 'image',
          data: image.data,
          mimeType: image.mediaType
        })),
        { type: 'text', text: turn.prompt }
      ]
      try {
        for (let refused = 0; ; refused += 1) {
          const reason = await promptOnce(prompt, used)
          if (signal.aborted || reason === 'cancelled') return { result: 'interrupted' }
          if (reason === 'refusal') return { result: 'error', error: 'The model refused to go on' }
          // A refused call ends its turn there, without a word of why: it goes on, told.
          if (refusals.length === 0 || refused >= MAX_REFUSALS) return { result: 'success' }
          const why = refusals.splice(0).join('\n')
          prompt = [{ type: 'text', text: `A call did not go through. ${why}\nGo on from there.` }]
        }
      } finally {
        calls.clear()
        log.usage({
          inputTokens: used.input,
          outputTokens: used.output,
          costUsd: 0,
          contextUsed: context.used,
          contextWindow: context.size
        })
      }
    },
    async interrupt() {
      stopping.abort()
      rpc.notify('session/cancel', { sessionId })
    },
    close: () => rpc.close(),
    ended: rpc.ended
  }
}

/**
 * Runs a thread's turns with the user's own Antigravity CLI through `agy acp`, the Agent Client
 * Protocol (03 §3.5).
 */
export function agyRunner(options: { executable?: string } = {}): Runner {
  return {
    async models(wsl) {
      const listed = await output(
        cliStart('agy', ['models'], { executable: options.executable, wsl })
      )
      if (listed === null) throw new Error('Antigravity did not list its models')
      return agyModelsIn(listed)
    },
    open: (session) => cliSession(session, (context) => agyDriver(context, options.executable))
  }
}
