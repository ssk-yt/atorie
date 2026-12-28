import type { ModelOption } from '#threads/protocol/schema'

import { callOpenPencilTool } from './scripted-mcp'
import type {
  Runner,
  RunnerSession,
  RunResult,
  SessionEntry,
  SessionOptions,
  TurnInput
} from './types'

/** The models the stand-in offers: two, so a test can pick one and see a missing one replaced. */
export const SCRIPTED_MODELS: ModelOption[] = [
  {
    id: 'scripted-large',
    label: 'Scripted L',
    aliases: ['large'],
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium'
  },
  {
    id: 'scripted-small',
    label: 'Scripted S',
    aliases: ['small'],
    efforts: ['low', 'medium'],
    defaultEffort: 'low'
  }
]
/** Tokens the stand-in counts per character it reads or writes, for the context ring. */
const TOKENS_PER_CHAR = 50
const SCRIPTED_WINDOW = 200_000

/**
 * One thing a scripted agent does: say some text, call a tool and get its result, think for a
 * while with nothing to show, or fail its run. A `live` step calls the OpenPencil tool on the thread's MCP server for real, when it has one.
 */
export type ScriptStep =
  | { say: string }
  | { thinkMs: number }
  | { fail: string }
  | { tool: string; input: Record<string, unknown>; result?: string; ok?: boolean; live?: boolean }

/**
 * What the scripted agent does for a prompt; the whole conversation so far is passed too, and the
 * instructions the Companion gives the thread.
 */
export type Script = (prompt: string, history: SessionEntry[], instructions: string) => ScriptStep[]

/** How long the scripted agent waits between pieces, so streaming can be seen and tested. */
const STEP_MS = 20
/** How many such waits summarizing the conversation takes: long enough for a browser test to see. */
const COMPACT_STEPS = 150

type ToolStep = Extract<ScriptStep, { tool: string }>

/** What an allowed tool step answers: the server's result for a live step, else the script's. */
async function toolOutcome(step: ToolStep, session: SessionOptions, callId: string) {
  const { mcp } = session
  const called =
    step.live && mcp && 'url' in mcp
      ? await callOpenPencilTool(mcp, step.tool, step.input, callId)
      : null
  return { ok: called?.ok ?? step.ok ?? true, result: called?.text ?? step.result ?? 'ok' }
}

/**
 * A stand-in for a coding agent: it follows a script instead of calling a model, writes the same
 * kind of session lines Claude Code writes, and streams text the same way. Tests and the mock use
 * it, so they need no login, cost nothing, and give the same result every time (07 §1).
 */
export function scriptedRunner(
  script: Script,
  options: { stepMs?: number; startMs?: number } = {}
): Runner {
  const stepMs = options.stepMs ?? STEP_MS
  // How long it takes to start before it writes anything, as a CLI takes seconds to.
  const startMs = options.startMs ?? 0
  return {
    models: async () => SCRIPTED_MODELS,
    open: (session) => scriptedSession(script, session, stepMs, startMs)
  }
}

/**
 * The stand-in's process: it starts once, reads the session once as Claude Code does on resume,
 * and keeps what it writes, so a later turn sees the whole conversation.
 */
function scriptedSession(
  script: Script,
  session: SessionOptions,
  stepMs: number,
  startMs: number
): RunnerSession {
  const process = Promise.withResolvers<undefined>()
  const started = (async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, startMs)
    })
    return (await session.transcript.load()) ?? []
  })()
  let busy = false
  return {
    send(turn) {
      if (busy) throw new Error('A turn is already running in this session')
      busy = true
      const stop = new AbortController()
      const done = (async () => {
        const history = await started
        try {
          return await runTurn(script, session, turn, history, stop.signal, stepMs)
        } finally {
          busy = false
        }
      })()
      return {
        done,
        async interrupt() {
          stop.abort()
        }
      }
    },
    // The stand-in has one model and no modes; a change is taken and has no effect.
    setModel: () => Promise.resolve(),
    setMode: () => Promise.resolve(),
    async close() {
      process.resolve(undefined)
    },
    ended: process.promise
  }
}

/** Waits `ms`, or until the turn is stopped. */
function think(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

/** Writes a call's arguments a piece at a time, as a model does, unless the turn is stopped. */
async function writeInput(
  step: ToolStep,
  callId: string,
  { events }: SessionOptions,
  signal: AbortSignal,
  stepMs: number
): Promise<void> {
  for (const piece of JSON.stringify(step.input).match(/[^]{1,8}/g) ?? []) {
    if (signal.aborted) return
    events.toolInput(callId, step.tool, piece)
    await think(stepMs, signal)
  }
}

/** One turn of the script; `history` grows with what it writes. */
async function runTurn(
  script: Script,
  session: SessionOptions,
  turn: TurnInput,
  history: SessionEntry[],
  signal: AbortSignal,
  stepMs: number
): Promise<RunResult> {
  const { events } = session
  const wait = () =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, stepMs)
    })
  const before = [...history]
  let parentUuid = history.at(-1)?.uuid ?? null
  const write = async (type: 'user' | 'assistant', content: unknown[]) => {
    const uuid = crypto.randomUUID()
    const entry: SessionEntry = {
      type,
      uuid,
      parentUuid,
      sessionId: session.sessionId,
      timestamp: new Date().toISOString(),
      message:
        type === 'user'
          ? { role: 'user', content }
          : { role: 'assistant', model: 'scripted', content }
    }
    parentUuid = uuid
    history.push(entry)
    await session.transcript.append([entry])
  }
  if (turn.prompt === '/compact') {
    // As Claude Code does: a boundary, then the summary it goes on from.
    const boundary: SessionEntry = {
      type: 'system',
      subtype: 'compact_boundary',
      uuid: crypto.randomUUID(),
      parentUuid: null,
      timestamp: new Date().toISOString()
    }
    parentUuid = boundary.uuid ?? null
    events.compacting(true)
    await think(stepMs * COMPACT_STEPS, signal)
    events.compacting(false)
    if (signal.aborted) return { result: 'interrupted' }
    history.splice(0, history.length, boundary)
    await session.transcript.append([boundary])
    await write('user', [{ type: 'text', text: 'Summary of the conversation so far.' }])
    return { result: 'success' }
  }
  await write('user', [{ type: 'text', text: turn.prompt }])
  for (const step of script(turn.prompt, before, session.instructions)) {
    if (signal.aborted) return { result: 'interrupted' }
    if ('thinkMs' in step) {
      await think(step.thinkMs, signal)
      continue
    }
    if ('fail' in step) return { result: 'error', error: step.fail }
    if ('say' in step) {
      const messageId = crypto.randomUUID()
      for (const word of step.say.split(/(?<=\s)/)) {
        events.delta(messageId, 'text', word)
        await wait()
        if (signal.aborted) return { result: 'interrupted' }
      }
      await write('assistant', [{ type: 'text', text: step.say }])
      continue
    }
    const callId = `toolu_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`
    if (step.tool.endsWith('__render')) await writeInput(step, callId, session, signal, stepMs)
    await write('assistant', [{ type: 'tool_use', id: callId, name: step.tool, input: step.input }])
    events.toolCalled(callId, step.tool, step.input)
    // Asked as Claude Code asks: a denied call fails with the reason, and the script goes on.
    const decision = await session.canUseTool(step.tool, step.input, { signal, toolUseID: callId })
    if (signal.aborted) return { result: 'interrupted' }
    await wait()
    const denied = decision.behavior === 'deny' ? decision.message : null
    const { ok, result } =
      denied === null ? await toolOutcome(step, session, callId) : { ok: false, result: denied }
    events.toolResult(callId, ok, result)
    await write('user', [
      { type: 'tool_result', tool_use_id: callId, content: result, is_error: !ok }
    ])
  }
  // Context grows with the conversation, so the ring moves from run to run.
  const written = turn.prompt.length * TOKENS_PER_CHAR
  events.usage({
    inputTokens: written,
    outputTokens: written,
    costUsd: 0.01,
    contextUsed: Math.min(SCRIPTED_WINDOW, history.length * 1000 + written),
    contextWindow: SCRIPTED_WINDOW
  })
  return { result: 'success' }
}
