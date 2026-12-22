import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'

import { MANIFEST, type HeadlessManifest } from '#headless/manifest'
import * as v from 'valibot'

import { MINUTE_MS, SECOND_MS } from '@open-pencil/std/timing'

/*
 * The front door of `atorie mcp`. A coding agent starts its MCP servers with every session, most of
 * which never look at a design, and the full server is large: this answers what a client asks on
 * starting, and starts the full one with the first call, for as long as calls come.
 */

/** How long after its last call the full server is let go, with the documents it holds. */
const IDLE_MS = 30 * MINUTE_MS
const LEAVE_TIMEOUT_MS = 10 * SECOND_MS
const JSONRPC_INTERNAL_ERROR = -32603
/** The ID of the `initialize` this sends the full server, whose answer the client never sees. */
const REPLAY_ID = 'atorie-front-initialize'

const messageSchema = v.looseObject({
  id: v.optional(v.union([v.string(), v.number()])),
  method: v.optional(v.string()),
  params: v.optional(v.looseObject({}))
})
type Message = v.InferOutput<typeof messageSchema>

/** The full server, as lines in and out of it. */
export type FullServer = { send: (line: string) => void; end: () => void }

export type FrontOptions = {
  manifest: HeadlessManifest
  disabledTools: readonly string[]
  write: (line: string) => void
  startFull: (on: { line: (line: string) => void; exit: () => void }) => FullServer
  idleMs?: number
}

export function createFront(options: FrontOptions) {
  const { manifest, write } = options
  const idleMs = options.idleMs ?? IDLE_MS
  const tools = manifest.tools.filter((tool) => !options.disabledTools.includes(tool.name))
  let initialize: Message | null = null
  let full: FullServer | null = null
  /** Lines held until the full server has answered the replayed `initialize`; null after it. */
  let held: string[] | null = null
  let idle: ReturnType<typeof setTimeout> | undefined
  let onGone: (() => void) | null = null
  const waiting = new Set<string | number>()

  const answer = (id: string | number | undefined, body: Record<string, unknown>) => {
    if (id !== undefined) write(JSON.stringify({ jsonrpc: '2.0', id, ...body }))
  }
  const read = (line: string): Message | null => {
    const parsed = v.safeParse(v.pipe(v.string(), v.parseJson(), messageSchema), line)
    return parsed.success ? parsed.output : null
  }

  function rest() {
    clearTimeout(idle)
    if (!full || waiting.size > 0) return
    idle = setTimeout(() => full?.end(), idleMs)
  }

  function fromFull(line: string) {
    const message = read(line)
    if (message?.id === REPLAY_ID) {
      full?.send(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))
      for (const kept of held ?? []) full?.send(kept)
      held = null
      return
    }
    if (message?.id !== undefined && message.method === undefined) waiting.delete(message.id)
    write(line)
    rest()
  }

  function gone() {
    clearTimeout(idle)
    full = null
    held = null
    for (const id of waiting)
      answer(id, {
        error: { code: JSONRPC_INTERNAL_ERROR, message: 'Atorie stopped; call the tool again' }
      })
    waiting.clear()
    onGone?.()
  }

  function toFull(line: string, message: Message) {
    clearTimeout(idle)
    if (message.id !== undefined && message.method !== undefined) waiting.add(message.id)
    if (!full) {
      full = options.startFull({ line: fromFull, exit: gone })
      if (initialize) {
        held = []
        full.send(JSON.stringify({ ...initialize, id: REPLAY_ID }))
      }
    }
    if (held) held.push(line)
    else full.send(line)
  }

  return {
    receive(line: string) {
      const message = read(line)
      if (!message) return
      if (message.method === 'initialize') {
        initialize = message
        const asked = message.params?.protocolVersion
        const protocolVersion =
          typeof asked === 'string' && manifest.protocolVersions.includes(asked)
            ? asked
            : manifest.initialize.protocolVersion
        answer(message.id, { result: { ...manifest.initialize, protocolVersion } })
      } else if (message.method === 'ping') answer(message.id, { result: {} })
      else if (message.method === 'tools/list') answer(message.id, { result: { tools } })
      // With no full server there is nothing a notification is about.
      else if (message.id !== undefined || full) {
        if (message.method !== 'notifications/initialized') toFull(line, message)
      }
    },
    /** Lets the full server leave its rooms, and resolves once it has. */
    close(): Promise<void> {
      if (!full) return Promise.resolve()
      return new Promise((resolve) => {
        onGone = resolve
        full?.end()
      })
    }
  }
}

const settingsSchema = v.object({ disabledTools: v.array(v.string()) })

/** The tools the person turned off in the app, which the Companion keeps beside the program. */
async function disabledTools(): Promise<string[]> {
  const file = join(dirname(process.execPath), 'atorie-mcp.json')
  const text = await readFile(file, 'utf8').catch(() => null)
  const kept = v.safeParse(v.pipe(v.string(), v.parseJson(), settingsSchema), text)
  return kept.success ? kept.output.disabledTools : []
}

/** Runs `atorie mcp` from a build: the front door here, the full server as `atorie mcp-full`. */
export async function runFront(manifest: HeadlessManifest | null = MANIFEST): Promise<void> {
  if (!manifest) {
    const { runHeadlessMCP } = await import('#headless/server')
    await runHeadlessMCP()
    return
  }
  const disabled = await disabledTools()
  const front = createFront({
    manifest,
    disabledTools: disabled,
    write: (line) => void process.stdout.write(`${line}\n`),
    startFull: (on) => {
      const child = spawn(process.execPath, ['mcp-full'], {
        stdio: ['pipe', 'pipe', 'inherit'],
        env: { ...process.env, OPENPENCIL_MCP_DISABLED_TOOLS: disabled.join(',') },
        windowsHide: true
      })
      let exited = false
      const exit = () => {
        if (exited) return
        exited = true
        on.exit()
      }
      child.on('error', exit)
      child.on('close', exit)
      // Written to as it stops, a pipe fails; its exit is what counts.
      child.stdin.on('error', () => undefined)
      createInterface({ input: child.stdout }).on('line', on.line)
      return {
        send: (line) => void child.stdin.write(`${line}\n`),
        end: () => void child.stdin.end()
      }
    }
  })
  let leaving = false
  const leave = () => {
    if (leaving) return
    leaving = true
    setTimeout(() => process.exit(0), LEAVE_TIMEOUT_MS)
    void front.close().finally(() => process.exit(0))
  }
  process.on('SIGINT', leave)
  process.on('SIGTERM', leave)
  createInterface({ input: process.stdin })
    .on('line', (line) => front.receive(line))
    .on('close', leave)
}
