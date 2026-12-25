import { tmpdir } from 'node:os'

import { BROWSER_PREFIX, BROWSER_SERVER, UNUSED_BROWSER_TOOLS } from '#threads/browser/browsers'
import { output } from '#threads/clis/find'
import { cliStart } from '#threads/clis/start'
import type { WSLCLI } from '#threads/clis/wsl'
import type { ModelOption } from '#threads/protocol/schema'
import * as v from 'valibot'

import { startChildRPC, type ChildRPC } from './child-rpc'
import {
  asWritten,
  cliSession,
  instructionsWithSkills,
  type CLIDriver,
  type DriverContext
} from './cli-session'
import type { ResultPart } from './session-log'
import type { RateLimitReport, Runner, RunResult, SessionOptions, TurnInput } from './types'

const OPENPENCIL_SERVER = 'openpencil'
const OPENPENCIL_PREFIX = `mcp__${OPENPENCIL_SERVER}__`

/**
 * What a thread's agent goes without: a shell, subagents, and what the person added to their own
 * Codex. It works on the document through the MCP servers it is given, as Claude Code does here.
 */
const FEATURES_OFF = [
  'shell_tool',
  'unified_exec',
  'multi_agent',
  'multi_agent_v2',
  'apps',
  'plugins',
  'hooks',
  'memories',
  'goals',
  'image_generation',
  'browser_use',
  'browser_use_external',
  'computer_use',
  'in_app_browser',
  'tool_suggest'
]
/** The features that must be turned off by name: Codex refusing to start is better than a shell. */
const NEVER_ON = new Set(['shell_tool', 'unified_exec'])
/** It opens any picture on the computer, without asking. */
const PICTURES = 'view_image'
/** The efforts the composer offers; Codex's others have the agent hand work to more of itself. */
const EFFORTS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
/** An OpenPencil tool may wait on another thread, or on the person. */
const TOOL_TIMEOUT_SECONDS = 600

const modelListSchema = v.object({
  data: v.array(
    v.object({
      id: v.string(),
      displayName: v.string(),
      description: v.optional(v.string()),
      hidden: v.optional(v.boolean()),
      isDefault: v.optional(v.boolean()),
      defaultReasoningEffort: v.optional(v.string()),
      supportedReasoningEfforts: v.optional(v.array(v.object({ reasoningEffort: v.string() })), [])
    })
  )
})
const ownServerSchema = v.object({
  command: v.optional(v.nullable(v.string())),
  url: v.optional(v.nullable(v.string()))
})
type OwnServers = Record<string, v.InferOutput<typeof ownServerSchema>>
const configSchema = v.object({
  config: v.looseObject({
    mcp_servers: v.optional(v.nullable(v.record(v.string(), ownServerSchema)))
  })
})
const threadSchema = v.object({ thread: v.object({ id: v.string() }) })
const turnSchema = v.object({
  turn: v.object({
    id: v.string(),
    status: v.string(),
    error: v.optional(v.nullable(v.object({ message: v.string() })))
  })
})
const deltaSchema = v.object({ itemId: v.string(), delta: v.string() })
const partSchema = v.looseObject({ type: v.string() })
const itemSchema = v.object({
  item: v.variant('type', [
    v.object({ type: v.literal('agentMessage'), id: v.string(), text: v.string() }),
    v.object({ type: v.literal('contextCompaction'), id: v.string() }),
    v.object({
      type: v.literal('mcpToolCall'),
      id: v.string(),
      server: v.string(),
      tool: v.string(),
      status: v.string(),
      arguments: v.unknown(),
      result: v.optional(v.nullable(v.object({ content: v.array(partSchema) }))),
      error: v.optional(v.nullable(v.object({ message: v.string() })))
    })
  ])
})
const tokensSchema = v.object({
  inputTokens: v.number(),
  outputTokens: v.number(),
  totalTokens: v.number()
})
const usageSchema = v.object({
  tokenUsage: v.object({
    total: tokensSchema,
    last: tokensSchema,
    modelContextWindow: v.nullable(v.number())
  })
})
const approvalSchema = v.object({
  threadId: v.string(),
  turnId: v.nullable(v.string()),
  serverName: v.string(),
  _meta: v.looseObject({
    codex_approval_kind: v.literal('mcp_tool_call'),
    tool_name: v.string(),
    tool_params: v.optional(v.nullable(v.record(v.string(), v.unknown())))
  })
})
const windowSchema = v.optional(
  v.nullable(
    v.object({
      usedPercent: v.number(),
      windowDurationMins: v.nullable(v.number()),
      resetsAt: v.nullable(v.number())
    })
  )
)
const limitsSchema = v.object({
  rateLimits: v.object({ primary: windowSchema, secondary: windowSchema })
})

/** Codex's usage windows by their length in minutes, as the left panel names them. */
const WINDOWS = new Map([
  [300, '5h'],
  [10_080, '7d']
])

/**
 * How a thread's Codex goes without those, from what its `features list` printed: Codex ends at
 * once on a feature it does not know, and which it knows differs by version. One from before
 * `view_image` could be turned off (0.146) offers it only where there are files to work on, so it
 * is given no such place; the MCP servers are reached all the same.
 */
export function codexLimitsFor(printed: string | null): { args: string[]; noFiles: boolean } {
  const known = new Set((printed ?? '').split('\n').map((line) => line.split(/\s/, 1)[0]))
  // It could not say: as for the newest.
  const all = !known.has('shell_tool')
  const off = [...FEATURES_OFF, PICTURES].filter(
    (feature) => all || known.has(feature) || NEVER_ON.has(feature)
  )
  return {
    args: off.flatMap((feature) => ['--disable', feature]),
    noFiles: !off.includes(PICTURES)
  }
}

/** The usage limits a `rateLimits` snapshot holds. */
export function codexLimits(params: unknown): RateLimitReport[] {
  const parsed = v.safeParse(limitsSchema, params)
  if (!parsed.success) return []
  const { primary, secondary } = parsed.output.rateLimits
  return [primary, secondary].flatMap((limit) => {
    const window = WINDOWS.get(limit?.windowDurationMins ?? 0)
    if (!limit || !window) return []
    const report: RateLimitReport = {
      window,
      status: limit.usedPercent >= 100 ? 'rejected' : 'allowed',
      utilization: limit.usedPercent / 100
    }
    // Codex says seconds since the epoch.
    if (limit.resetsAt !== null) report.resetsAt = limit.resetsAt * 1000
    return [report]
  })
}

async function initialize(rpc: ChildRPC) {
  await rpc.request('initialize', {
    clientInfo: { name: 'atorie', title: 'Atorie', version: '0.0.0' },
    capabilities: { experimentalApi: true, requestAttestation: false }
  })
  rpc.notify('initialized')
}

/** The models Codex offers this login, its default first. */
async function codexModels(executable?: string, wsl?: WSLCLI | null): Promise<ModelOption[]> {
  const rpc = startChildRPC(
    cliStart('codex', ['app-server'], { executable, wsl, cwd: wsl ? '/tmp' : tmpdir() }),
    { notified: () => undefined, asked: () => Promise.reject(new Error('Not available')) }
  )
  try {
    await initialize(rpc)
    const { data } = v.parse(modelListSchema, await rpc.request('model/list', {}))
    return data
      .filter((model) => !model.hidden)
      .toSorted((a, b) => Number(b.isDefault ?? false) - Number(a.isDefault ?? false))
      .map((model) => {
        const efforts = model.supportedReasoningEfforts
          .map((level) => level.reasoningEffort)
          .filter((level) => EFFORTS.has(level))
        const option: ModelOption = { id: model.id, label: model.displayName, aliases: [], efforts }
        if (model.description) option.description = model.description.slice(0, 300)
        const usual = model.defaultReasoningEffort
        if (usual && efforts.includes(usual)) option.defaultEffort = usual
        return option
      })
  } finally {
    await rpc.close()
  }
}

/** The MCP servers a thread's Codex has: Atorie's, the thread's browser, and none of the person's. */
function mcpServers(options: SessionOptions, own: OwnServers) {
  const servers: Record<string, unknown> = Object.fromEntries(
    // Codex takes no server without where it is, turned off or not.
    Object.entries(own).map(([name, { command, url }]) => [
      name,
      url ? { url, enabled: false } : { command: command ?? '', enabled: false }
    ])
  )
  // Every call is asked about, but for the tools that only read.
  const asked = { default_tools_approval_mode: 'prompt', tool_timeout_sec: TOOL_TIMEOUT_SECONDS }
  const { mcp } = options
  const reached = mcp && 'url' in mcp ? { url: mcp.url, http_headers: mcp.headers } : mcp
  if (reached)
    servers[OPENPENCIL_SERVER] = {
      ...reached,
      ...asked,
      enabled: true,
      tools: Object.fromEntries(
        options.allowedTools
          .filter((tool) => tool.startsWith(OPENPENCIL_PREFIX))
          .map((tool) => [tool.slice(OPENPENCIL_PREFIX.length), { approval_mode: 'approve' }])
      )
    }
  if (options.browser)
    servers[BROWSER_SERVER] = {
      ...options.browser,
      ...asked,
      enabled: true,
      disabled_tools: UNUSED_BROWSER_TOOLS.map((tool) =>
        tool.replace(BROWSER_PREFIX, 'agent_browser_')
      )
    }
  return servers
}

function resultParts(content: readonly v.InferOutput<typeof partSchema>[]): ResultPart[] {
  return content.flatMap((part): ResultPart[] => {
    if (part.type === 'text' && typeof part.text === 'string')
      return [{ type: 'text', text: part.text }]
    if (part.type === 'image' && typeof part.data === 'string') {
      const mediaType = typeof part.mimeType === 'string' ? part.mimeType : 'image/png'
      return [{ type: 'image', data: part.data, mediaType }]
    }
    return []
  })
}

async function codexDriver(
  { options, log, chosen, step }: DriverContext,
  executable?: string
): Promise<CLIDriver> {
  let settle: ((result: RunResult) => void) | null = null
  let threadId = ''
  let turnId: string | null = null
  /** What the agent is saying, by message, until it is whole. */
  const saying = new Map<string, string>()
  let usage: v.InferOutput<typeof usageSchema>['tokenUsage'] | null = null
  let before = { inputTokens: 0, outputTokens: 0 }
  /** Why calls were refused, by tool, until the call ends as Codex's own bare words say. */
  const refused = new Map<string, string>()
  const stop = new AbortController()

  function finish(result: RunResult) {
    // Stopped in the middle of a message: what it had said stays.
    for (const text of saying.values()) log.said(text)
    saying.clear()
    if (usage) {
      const { total, last, modelContextWindow } = usage
      log.usage({
        inputTokens: total.inputTokens - before.inputTokens,
        outputTokens: total.outputTokens - before.outputTokens,
        costUsd: 0,
        contextUsed: last.totalTokens,
        contextWindow: modelContextWindow ?? 0
      })
      before = total
    }
    turnId = null
    const done = settle
    settle = null
    done?.(result)
  }

  function itemStarted(params: unknown) {
    const parsed = v.safeParse(itemSchema, params)
    if (!parsed.success) return
    const { item } = parsed.output
    if (item.type === 'mcpToolCall')
      log.called(item.id, `mcp__${item.server}__${item.tool}`, item.arguments)
    if (item.type === 'contextCompaction') options.events.compacting(true)
  }

  function itemCompleted(params: unknown) {
    const parsed = v.safeParse(itemSchema, params)
    if (!parsed.success) return
    const { item } = parsed.output
    if (item.type === 'agentMessage') {
      saying.delete(item.id)
      log.said(item.text)
    } else if (item.type === 'contextCompaction') options.events.compacting(false)
    else {
      const name = `mcp__${item.server}__${item.tool}`
      const ok = item.status === 'completed'
      const why = ok ? undefined : (refused.get(name) ?? item.error?.message)
      if (!ok) refused.delete(name)
      log.finished({
        id: item.id,
        name,
        input: item.arguments,
        ok,
        result: why ? [{ type: 'text', text: why }] : resultParts(item.result?.content ?? [])
      })
    }
  }

  function turnCompleted(params: unknown) {
    const { turn } = v.parse(turnSchema, params)
    if (turn.status === 'completed') finish({ result: 'success' })
    else if (turn.status === 'interrupted') finish({ result: 'interrupted' })
    else finish({ result: 'error', error: turn.error?.message ?? 'Codex could not go on' })
  }

  function delta(params: unknown, kind: 'text' | 'thinking') {
    const parsed = v.safeParse(deltaSchema, params)
    if (!parsed.success) return
    const { itemId, delta: text } = parsed.output
    if (kind === 'text') saying.set(itemId, (saying.get(itemId) ?? '') + text)
    log.delta(itemId, kind, text)
  }

  const heard: Record<string, (params: unknown) => void> = {
    'item/started': itemStarted,
    'item/completed': itemCompleted,
    'item/agentMessage/delta': (params) => delta(params, 'text'),
    'item/reasoning/summaryTextDelta': (params) => delta(params, 'thinking'),
    'turn/completed': turnCompleted,
    'thread/tokenUsage/updated': (params) => {
      const parsed = v.safeParse(usageSchema, params)
      if (!parsed.success) return
      usage = parsed.output.tokenUsage
      step()
    },
    'account/rateLimits/updated': (params) => {
      for (const report of codexLimits(params)) options.events.rateLimit(report)
    }
  }

  /** Codex asks before an MCP tool runs; its refusal has no words, so they follow as a message. */
  async function approve(params: unknown) {
    const parsed = v.safeParse(approvalSchema, params)
    if (!parsed.success) return { action: 'decline', content: null, _meta: null }
    const { serverName, _meta: call } = parsed.output
    const input = call.tool_params ?? {}
    const name = `mcp__${serverName}__${call.tool_name}`
    const decision = asWritten(
      await log.canUseTool(name, input, { signal: stop.signal, toolUseID: '' }),
      input
    )
    if (decision.behavior === 'allow') return { action: 'accept', content: {}, _meta: null }
    refused.set(name, decision.message)
    void rpc
      .request('turn/steer', {
        threadId,
        expectedTurnId: parsed.output.turnId,
        input: [{ type: 'text', text: `${call.tool_name}: ${decision.message}`, text_elements: [] }]
      })
      // The turn ended first, as when the person stopped it.
      .catch(() => undefined)
    return { action: 'decline', content: null, _meta: null }
  }

  const at = { executable, wsl: options.wsl, cwd: options.cwd }
  const limits = codexLimitsFor(await output(cliStart('codex', ['features', 'list'], at)))
  const rpc = startChildRPC(cliStart('codex', ['app-server', ...limits.args], at), {
    notified: (method, params) => heard[method]?.(params),
    async asked(method, params) {
      if (method === 'mcpServer/elicitation/request') return approve(params)
      if (method.endsWith('/requestApproval')) return { decision: 'decline' }
      if (method === 'item/tool/requestUserInput') return { answers: {} }
      throw new Error(`${method} is not available in a thread`)
    }
  })
  const ended = async () => {
    const why = await rpc.ended
    stop.abort()
    finish({ result: 'error', error: why || 'Codex ended before the turn did' })
  }
  void ended()

  try {
    await initialize(rpc)
    const { config } = v.parse(
      configSchema,
      await rpc.request('config/read', { includeLayers: false, cwd: options.cwd })
    )
    const started = await rpc.request('thread/start', {
      model: chosen.model,
      cwd: options.cwd,
      // The thread's transcript is what lasts; the person's own list of sessions stays theirs.
      ephemeral: true,
      approvalPolicy: 'untrusted',
      approvalsReviewer: 'user',
      sandbox: 'read-only',
      ...(limits.noFiles && { environments: [] }),
      developerInstructions: instructionsWithSkills(options),
      config: {
        web_search: 'disabled',
        project_doc_max_bytes: 0,
        mcp_servers: mcpServers(options, config.mcp_servers ?? {})
      }
    })
    threadId = v.parse(threadSchema, started).thread.id
  } catch (error) {
    await rpc.close()
    throw error
  }
  void (async () => {
    // An API key has no such limits.
    const spent = await rpc.request('account/rateLimits/read').catch(() => null)
    for (const report of codexLimits(spent)) options.events.rateLimit(report)
  })()

  return {
    async prompt(turn: TurnInput) {
      const done = new Promise<RunResult>((resolve) => {
        settle = resolve
      })
      const answer = await rpc.request('turn/start', {
        threadId,
        model: chosen.model,
        effort: chosen.effort,
        summary: 'auto',
        input: [
          ...turn.images.map((image) => ({
            type: 'image',
            url: `data:${image.mediaType};base64,${image.data}`
          })),
          { type: 'text', text: turn.prompt, text_elements: [] }
        ]
      })
      // Over already, for one that failed at once.
      if (settle) turnId = v.parse(turnSchema, answer).turn.id
      return done
    },
    async interrupt() {
      if (turnId) await rpc.request('turn/interrupt', { threadId, turnId })
    },
    close: () => rpc.close(),
    ended: rpc.ended
  }
}

/**
 * Runs a thread's turns with the user's own Codex through `codex app-server` (03 §3.3), which
 * keeps nothing of them itself: the shared transcript is the conversation.
 */
export function codexRunner(options: { executable?: string } = {}): Runner {
  return {
    models: (wsl) => codexModels(options.executable, wsl),
    open: (session) => cliSession(session, (context) => codexDriver(context, options.executable))
  }
}
