import { createInterface } from 'node:readline'

import type { LocalServer } from '#threads/browser/browsers'
import type { HTTPServer } from '#threads/runners/types'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import * as v from 'valibot'

import { errorMessage } from '@open-pencil/std/errors'

/*
 * An MCP server reached at an address, as one a CLI starts (fork, docs/03 §3.6): a CLI inside WSL
 * often cannot reach Windows' 127.0.0.1, but it can run this program of Windows, which can.
 * Messages pass through as they are, a line each on this side.
 */

/** Names the server to reach, in the environment, since arguments show in lists of processes. */
const RELAY_ENV = 'ATORIE_RELAY'
const serverSchema = v.pipe(
  v.string(),
  v.parseJson(),
  v.object({ url: v.pipe(v.string(), v.url()), headers: v.record(v.string(), v.string()) })
)
const requestSchema = v.object({ id: v.union([v.string(), v.number()]), method: v.string() })
const initializedSchema = v.object({ result: v.object({ protocolVersion: v.string() }) })

/** `program mcp-relay` as the server a CLI starts to reach `server`. */
export function relayTo(server: HTTPServer, program: string): LocalServer {
  return {
    command: program,
    args: ['mcp-relay'],
    env: { [RELAY_ENV]: JSON.stringify({ url: server.url, headers: server.headers }) }
  }
}

/** Passes messages between this process's input and output and the server, until the input ends. */
export async function runRelay() {
  const { url, headers } = v.parse(serverSchema, process.env[RELAY_ENV])
  const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } })
  const write = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`)
  transport.onmessage = (message) => {
    const started = v.safeParse(initializedSchema, message)
    if (started.success) transport.setProtocolVersion(started.output.result.protocolVersion)
    write(message)
  }
  transport.onerror = (error) => process.stderr.write(`[relay] ${errorMessage(error)}\n`)
  await transport.start()

  const pass = async (line: string) => {
    const message = JSON.parse(line)
    try {
      await transport.send(message)
    } catch (error) {
      // Answered, or the agent would wait for it.
      const asked = v.safeParse(requestSchema, message)
      if (asked.success)
        write({
          jsonrpc: '2.0',
          id: asked.output.id,
          error: { code: -32603, message: errorMessage(error) }
        })
    }
  }
  let first: Promise<void> | null = null
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue
    // The first opens the session, which the others name; a tool's answer holds up no other call.
    if (first) await first
    const passed = pass(line)
    first ??= passed
  }
  // The server keeps a session until it is ended, and holds only so many.
  await transport.terminateSession().catch(() => undefined)
  await transport.close()
  process.exit(0)
}
