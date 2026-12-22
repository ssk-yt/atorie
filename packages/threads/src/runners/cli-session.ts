import { PLUGIN_FILES } from '#threads/plugin/files'

import { errorMessage } from '@open-pencil/std/errors'

import { conversationText, withConversation } from './history'
import { createSessionLog, type SessionLog } from './session-log'
import type {
  PermissionDecision,
  RunnerSession,
  RunResult,
  SessionOptions,
  TurnInput
} from './types'

/** What the thread sends to have the conversation summarized (`threads/compaction.ts`). */
const COMPACT_COMMAND = '/compact'
const SUMMARIZE = [
  'Write a summary of this whole conversation, for yourself to go on from: you will not see the conversation itself again.',
  'Say what the person asked for, in their words where the words matter; what was decided and why; what was done, with the IDs and names of the layers, pages, threads and files involved; and what is left to do.',
  'Write only the summary. Call no tools.'
].join(' ')

/** One CLI's process, as `cliSession` drives it. */
export interface CLIDriver {
  /** Sends a message and settles as the turn it starts ends. */
  prompt(turn: TurnInput): Promise<RunResult>
  /** Ends the turn going now, which then settles. */
  interrupt(): Promise<void>
  close(): Promise<void>
  /** Settles when the process has ended, closed or on its own. */
  readonly ended: Promise<unknown>
}

/** The model and effort a session's next turn runs with, which its driver reads as it starts one. */
export interface Chosen {
  model: string | undefined
  effort: string | undefined
}

export interface DriverContext {
  options: SessionOptions
  log: SessionLog
  chosen: Chosen
  /** Counts a step of the agent, a request to its model: over the limit, the turn ends. */
  step: () => void
}

/**
 * A thread's process of a CLI other than Claude Code, over `start`, which drives that CLI: the
 * turns one at a time, the conversation before it handed over with the first one, summarizing,
 * and the limit on how long a turn may go on. The transcript gets what it says and does.
 */
export function cliSession(
  options: SessionOptions,
  start: (context: DriverContext) => Promise<CLIDriver>
): RunnerSession {
  const chosen: Chosen = { model: options.model, effort: options.effort }
  const log = createSessionLog(options, () => chosen.model ?? 'unknown')
  const ended = Promise.withResolvers<undefined>()
  let turn = null as { interrupted: boolean; steps: number; over: boolean } | null
  let running: CLIDriver | null = null
  const closing = new AbortController()

  const driver = (async () => {
    const started = await start({
      options,
      log,
      chosen,
      step() {
        if (!turn) return
        turn.steps += 1
        if (turn.steps <= options.maxTurns || turn.over) return
        turn.over = true
        void running?.interrupt()
      }
    })
    running = started
    if (closing.signal.aborted) await started.close()
    void started.ended.finally(() => ended.resolve(undefined))
    return started
  })()
  // A CLI that could not start says so to the first message, and is then gone.
  driver.catch(() => ended.resolve(undefined))

  /** What was said before this process, for its first message to bring along. */
  let before: Promise<string> | null = options.resume
    ? options.transcript.load().then((entries) => conversationText(entries ?? []))
    : null
  before?.catch(() => undefined)

  async function run(current: NonNullable<typeof turn>, input: TurnInput): Promise<RunResult> {
    const cli = await driver
    const earlier = (await before) ?? ''
    if (current.interrupted) return { result: 'interrupted' }
    const summarize = input.prompt === COMPACT_COMMAND
    if (summarize) {
      options.events.compacting(true)
      log.setAside()
    } else log.person(input.prompt, input.images)
    try {
      const prompt = withConversation(earlier, summarize ? SUMMARIZE : input.prompt)
      const outcome = await cli.prompt({ ...input, prompt })
      before = null
      if (summarize) {
        const summary = log.takeAside()
        if (outcome.result === 'success' && summary) log.summarized(summary)
      }
      return outcome
    } finally {
      if (summarize) {
        log.takeAside()
        options.events.compacting(false)
      }
    }
  }

  return {
    send(input) {
      if (turn) throw new Error('A turn is already running in this session')
      const current = { interrupted: false, steps: 0, over: false }
      turn = current
      const done = (async (): Promise<RunResult> => {
        try {
          const outcome = await run(current, input)
          if (current.interrupted) return { result: 'interrupted' }
          return current.over ? { result: 'maxTurns' } : outcome
        } catch (error) {
          if (current.interrupted || closing.signal.aborted) return { result: 'interrupted' }
          return { result: 'error', error: errorMessage(error) }
        } finally {
          turn = null
        }
      })()
      return {
        done,
        async interrupt() {
          current.interrupted = true
          await running?.interrupt().catch(() => running?.close())
        }
      }
    },
    setModel: async (model) => {
      chosen.model = model
    },
    setEffort: async (effort) => {
      chosen.effort = effort
    },
    // The mode is asked of the thread at each tool call.
    setMode: () => Promise.resolve(),
    async close() {
      closing.abort()
      await running?.close()
    },
    ended: ended.promise
  }
}

/** The agent's instructions with the skills it may use, for a CLI that has none of its own here. */
export function instructionsWithSkills(options: SessionOptions): string {
  const skills = options.skills.flatMap((name) => {
    const text = PLUGIN_FILES[`skills/${name.split(':').at(-1)}/SKILL.md`]
    return text ? [text.trim()] : []
  })
  if (skills.length === 0) return options.instructions
  return [
    options.instructions,
    '# Skills',
    'Ways of working you have. Each begins with its name and when to use it: follow one when its description fits what is asked, and leave the others alone.',
    ...skills
  ].join('\n\n')
}

const sameURL = (a: unknown, b: unknown) =>
  typeof a === 'string' && typeof b === 'string' && URL.parse(a)?.href === b

/**
 * A decision for a CLI that runs a call only as the agent wrote it: where the call was let
 * through with something else in its place, it is refused with what to call instead.
 */
export function asWritten(
  decision: PermissionDecision,
  input: Record<string, unknown>
): PermissionDecision {
  if (decision.behavior === 'deny' || !decision.input) return decision
  const wanted = decision.input
  const names = new Set([...Object.keys(input), ...Object.keys(wanted)])
  const same = [...names].every(
    (name) =>
      JSON.stringify(input[name]) === JSON.stringify(wanted[name]) ||
      (name === 'url' && sameURL(input[name], wanted[name]))
  )
  if (same) return { behavior: 'allow' }
  return {
    behavior: 'deny',
    message: `Call it again with exactly this input: ${JSON.stringify(wanted)}`
  }
}
