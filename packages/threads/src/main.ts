#!/usr/bin/env bun
import { homedir } from 'node:os'
import { join } from 'node:path'

import { createCompanion } from '#threads/companion'
import { claudeRunner } from '#threads/runners/claude'
import { echoScript } from '#threads/runners/echo-script'
import { scriptedRunner } from '#threads/runners/scripted'
import { startCompanionServer } from '#threads/server/socket'
import { openStore } from '#threads/store/db'

import { randomHex } from '@open-pencil/std/random'
import { DAY_MS } from '@open-pencil/std/timing'

/** Printed once on stdout when the Companion listens; the app reads the port and token from it. */
export const READY_PREFIX = 'openfigma-threads-ready'

const requestedPort = Number(process.env.OPENFIGMA_THREADS_PORT ?? 0)
const token = process.env.OPENFIGMA_THREADS_TOKEN || randomHex(32)
const dataRoot =
  process.env.OPENFIGMA_THREADS_DATA ||
  join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'openfigma')
const mcpURL = process.env.OPENFIGMA_MCP_URL
// This machine's own record (06 §3), cleaned on start and once a day.
const store = openStore(join(dataRoot, 'threads.db'))
store.sessions.settle()
store.cleanup()
const cleanup = setInterval(() => store.cleanup(), DAY_MS)
const scripted = process.env.OPENFIGMA_THREADS_RUNNER === 'scripted'
const companion = createCompanion({
  // Browser tests run a scripted stand-in: no login, no cost, the same reply every time.
  runner: scripted
    ? scriptedRunner(echoScript, {
        startMs: Number(process.env.OPENFIGMA_THREADS_SCRIPT_START_MS ?? 0)
      })
    : claudeRunner(),
  // The stand-in is always there and logged in, wherever Claude Code is or is not.
  ...(scripted
    ? {
        detectCLIs: async () => ({
          claude: { found: true, loggedIn: true, version: 'scripted' },
          codex: { found: false, loggedIn: false }
        })
      }
    : {}),
  workRoot: join(dataRoot, 'threads'),
  store,
  mcp: mcpURL ? { url: mcpURL, token: process.env.OPENFIGMA_MCP_TOKEN || null } : null
})
const server = startCompanionServer({
  token,
  port: Number.isInteger(requestedPort) && requestedPort > 0 ? requestedPort : 0,
  methods: companion.methods,
  onConnect: (connection) => {
    companion.onConnect(connection)
    process.stderr.write(`[threads] app connected (#${connection.id})\n`)
  },
  onDisconnect: (connection) => {
    companion.onDisconnect(connection)
    process.stderr.write(`[threads] app disconnected (#${connection.id})\n`)
  }
})

process.stdout.write(`${JSON.stringify({ ready: READY_PREFIX, port: server.port, token })}\n`)
process.stderr.write(
  `[threads] listening on ws://127.0.0.1:${server.port}${mcpURL ? `, agents edit through ${mcpURL}` : ''}\n`
)

const shutdown = async () => {
  clearInterval(cleanup)
  await companion.close()
  await server.stop()
  store.close()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
