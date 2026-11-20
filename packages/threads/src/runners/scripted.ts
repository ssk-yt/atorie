import type { ModelOption } from '#threads/protocol/schema'

import type { Runner, RunEvents, RunInput, RunResult, SessionEntry } from './types'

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

/** One thing a scripted agent does: say some text, or call a tool and get its result. */
export type ScriptStep =
  | { say: string }
  | { tool: string; input: Record<string, unknown>; result?: string; ok?: boolean }

/** What the scripted agent does for a prompt; the whole conversation so far is passed too. */
export type Script = (prompt: string, history: SessionEntry[]) => ScriptStep[]

/** How long the scripted agent waits between pieces, so streaming can be seen and tested. */
const STEP_MS = 20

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
    start(input: RunInput, events: RunEvents) {
      const stop = new AbortController()
      const wait = () =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, stepMs)
        })
      const done = (async (): Promise<RunResult> => {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, startMs)
        })
        const history = (await input.transcript.load()) ?? []
        let parentUuid = history.at(-1)?.uuid ?? null
        const line = (type: 'user' | 'assistant', content: unknown[]): SessionEntry => {
          const uuid = crypto.randomUUID()
          const entry: SessionEntry = {
            type,
            uuid,
            parentUuid,
            sessionId: input.sessionId,
            timestamp: new Date().toISOString(),
            message:
              type === 'user'
                ? { role: 'user', content }
                : { role: 'assistant', model: 'scripted', content }
          }
          parentUuid = uuid
          return entry
        }
        await input.transcript.append([line('user', [{ type: 'text', text: input.prompt }])])
        for (const step of script(input.prompt, history)) {
          if (stop.signal.aborted) return { result: 'interrupted' }
          if ('say' in step) {
            const messageId = crypto.randomUUID()
            for (const word of step.say.split(/(?<=\s)/)) {
              events.delta(messageId, 'text', word)
              await wait()
              if (stop.signal.aborted) return { result: 'interrupted' }
            }
            await input.transcript.append([line('assistant', [{ type: 'text', text: step.say }])])
            continue
          }
          const callId = `toolu_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`
          await input.transcript.append([
            line('assistant', [
              { type: 'tool_use', id: callId, name: step.tool, input: step.input }
            ])
          ])
          events.toolCalled(callId, step.tool, step.input)
          // Asked as Claude Code asks: a denied call fails with the reason, and the script goes on.
          const decision = await input.canUseTool(step.tool, step.input, {
            signal: stop.signal,
            toolUseID: callId
          })
          if (stop.signal.aborted) return { result: 'interrupted' }
          await wait()
          const denied = decision.behavior === 'deny' ? decision.message : null
          const ok = denied === null && (step.ok ?? true)
          const result = denied ?? step.result ?? 'ok'
          events.toolResult(callId, ok, result)
          await input.transcript.append([
            line('user', [
              { type: 'tool_result', tool_use_id: callId, content: result, is_error: !ok }
            ])
          ])
        }
        // Context grows with the conversation, so the ring moves from run to run.
        const written = input.prompt.length * TOKENS_PER_CHAR
        events.usage({
          inputTokens: written,
          outputTokens: written,
          costUsd: 0.01,
          contextUsed: Math.min(SCRIPTED_WINDOW, (history.length + 2) * 1000 + written),
          contextWindow: SCRIPTED_WINDOW
        })
        return { result: 'success' }
      })()
      return {
        done,
        async interrupt() {
          stop.abort()
        }
      }
    }
  }
}
