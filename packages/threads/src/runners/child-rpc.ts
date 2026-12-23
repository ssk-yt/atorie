import type { Start } from '#threads/clis/find'
import * as v from 'valibot'

import { errorMessage } from '@open-pencil/std/errors'

/** How much of what a CLI says on stderr is kept, to say why it ended. */
const STDERR_KEPT = 2000

const idSchema = v.union([v.number(), v.string()])
const messageSchema = v.object({
  id: v.optional(v.nullable(idSchema)),
  method: v.optional(v.string()),
  params: v.optional(v.unknown()),
  result: v.optional(v.unknown()),
  error: v.optional(v.looseObject({ message: v.optional(v.string()) }))
})

export interface ChildRPC {
  request(method: string, params?: unknown): Promise<unknown>
  notify(method: string, params?: unknown): void
  /** Settles when the process has ended, stopped or on its own, with the last it said of why. */
  readonly ended: Promise<string>
  close(): Promise<void>
}

/** What a coding agent's process asks for or reports. */
export interface RPCHandlers {
  notified(method: string, params: unknown): void
  /** Its answer goes back; what it throws goes back as an error. */
  asked(method: string, params: unknown): Promise<unknown>
}

/**
 * A coding agent's CLI spoken to over its stdin and stdout, a JSON-RPC message a line, as both
 * `codex app-server` and an ACP agent take it.
 */
export function startChildRPC({ command, cwd, first }: Start, handlers: RPCHandlers): ChildRPC {
  const child = Bun.spawn(command, {
    cwd,
    env: process.env,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
    windowsHide: true
  })
  if (first !== undefined) void child.stdin.write(first)
  const waiting = new Map<number | string, PromiseWithResolvers<unknown>>()
  let nextId = 1
  let over = false

  const write = (message: object) => {
    if (over) return
    void child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
    void child.stdin.flush()
  }

  async function answer(id: number | string, method: string, params: unknown) {
    try {
      write({ id, result: await handlers.asked(method, params) })
    } catch (error) {
      write({ id, error: { code: -32603, message: errorMessage(error) } })
    }
  }

  function take(line: string) {
    const parsed = v.safeParse(v.pipe(v.string(), v.parseJson(), messageSchema), line)
    // Not a message, such as a line a wrapper script prints.
    if (!parsed.success) return
    const { id, method, params, result, error } = parsed.output
    if (method !== undefined) {
      if (id === undefined || id === null) handlers.notified(method, params)
      else void answer(id, method, params)
      return
    }
    if (id === undefined || id === null) return
    const call = waiting.get(id)
    waiting.delete(id)
    if (error) call?.reject(new Error(error.message ?? 'The coding agent refused a request'))
    else call?.resolve(result)
  }

  const said = (async () => {
    let kept = ''
    const decoder = new TextDecoder()
    for await (const chunk of child.stderr)
      kept = (kept + decoder.decode(chunk, { stream: true })).slice(-STDERR_KEPT)
    return kept.trim()
  })()

  const ended = (async () => {
    const decoder = new TextDecoder()
    let rest = ''
    for await (const chunk of child.stdout) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n')
      rest = lines.pop() ?? ''
      for (const line of lines) if (line.trim()) take(line)
    }
    await child.exited
    over = true
    const why = await said
    for (const call of waiting.values())
      call.reject(new Error(why ? `The coding agent ended: ${why}` : 'The coding agent ended'))
    waiting.clear()
    return why
  })()

  return {
    request(method, params) {
      if (over) return Promise.reject(new Error('The coding agent has ended'))
      const id = nextId
      nextId += 1
      const call = Promise.withResolvers<unknown>()
      waiting.set(id, call)
      write({ id, method, params })
      return call.promise
    },
    notify: (method, params) => write({ method, params }),
    ended,
    async close() {
      child.kill()
      await ended
    }
  }
}
