#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { createBrowsers } from '#threads/browser/browsers'
import { agentBrowserPath } from '#threads/browser/install'
import { createCompanion } from '#threads/companion'
import { claudeRunner } from '#threads/runners/claude'
import { echoScript } from '#threads/runners/echo-script'
import { scriptedRunner } from '#threads/runners/scripted'
import { scriptedBrowsers } from '#threads/runners/scripted-browser'
import { installAgentCommand } from '#threads/server/agent-command'
import { startEditorMCP } from '#threads/server/editor-bridge'
import { BRIDGE_PATH, COMPANION_PATH, startRemoteGate } from '#threads/server/remote-gate'
import { COMPANION_BUILD, startSelfUpdate } from '#threads/server/self-update'
import { startCompanionServer } from '#threads/server/socket'
import { openStore } from '#threads/store/db'
import { preparePlugin } from '#threads/threads/skills'

import { errorMessage } from '@open-pencil/std/errors'
import { randomHex } from '@open-pencil/std/random'
import { DAY_MS, MINUTE_MS } from '@open-pencil/std/timing'

/** Printed once on stdout when the Companion listens; the app reads the port and token from it. */
export const READY_PREFIX = 'atorie-threads-ready'

const dataHome = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
const dataRoot = process.env.ATORIE_THREADS_DATA || join(dataHome, 'atorie')
// Before the rename, the data folder was `openfigma`: its token, records, and files move along.
const renamedFrom = join(dataHome, 'openfigma')
if (!process.env.ATORIE_THREADS_DATA && !existsSync(dataRoot) && existsSync(renamedFrom))
  renameSync(renamedFrom, dataRoot)
/**
 * The editor a Companion on a person's own machine serves (`atorie-companion.exe`): set, it
 * listens on a fixed port with a token kept across starts, opens the editor to pair with it, and
 * takes the editor's MCP server from the app. Unset, the dev server started it and says all.
 */
const editorURL = process.env.ATORIE_EDITOR_URL
/** The port a Companion on a person's own machine listens on, which the editor pairs with. */
const OWN_MACHINE_PORT = 28491

/** This machine's Companion token, made once and kept, so the editor stays paired. */
function keptToken(): string {
  const file = join(dataRoot, 'companion-token')
  if (existsSync(file)) {
    const kept = readFileSync(file, 'utf8').trim()
    if (/^[0-9a-f]{64}$/.test(kept)) return kept
  }
  const made = randomHex(32)
  mkdirSync(dataRoot, { recursive: true })
  writeFileSync(file, made, { mode: 0o600 })
  return made
}

/**
 * A Companion reached from the person's other devices (fork, `remote-gate.ts`): the address
 * `tailscale serve` gives the gate, the gate's port here, and the Tailscale login let in. It
 * belongs to no browser on this machine, so it opens none, and what installed it updates it.
 */
const remote = process.env.ATORIE_REMOTE_URL
  ? {
      url: process.env.ATORIE_REMOTE_URL.replace(/\/$/, ''),
      port: Number(process.env.ATORIE_REMOTE_PORT),
      login: process.env.ATORIE_REMOTE_LOGIN ?? ''
    }
  : null
if (remote && (!editorURL || !remote.login || !Number.isInteger(remote.port)))
  throw new Error('ATORIE_REMOTE_URL needs ATORIE_EDITOR_URL, ATORIE_REMOTE_PORT and _LOGIN')
/** How long a run waits for a phone that was locked or left the editor, before it stops. */
const REMOTE_AWAY_MS = 30 * MINUTE_MS

// Behind the gate any port does; the fixed one stays for a Companion of this machine's own.
const fixedPort = editorURL && !remote ? OWN_MACHINE_PORT : 0
const requestedPort = Number(process.env.ATORIE_THREADS_PORT ?? fixedPort)
const token = process.env.ATORIE_THREADS_TOKEN || (editorURL ? keptToken() : randomHex(32))
const mcpURL = process.env.ATORIE_MCP_URL
const workRoot = join(dataRoot, 'threads')
// On a person's own machine the Companion serves the MCP tools itself: the editor it opens, from
// the web, starts no MCP server, and joins this one (docs/07 §9.1).
const served =
  editorURL && !mcpURL
    ? await startEditorMCP({
        editorOrigin: new URL(editorURL).origin,
        dataRoot,
        root: workRoot,
        awayMs: remote ? REMOTE_AWAY_MS : undefined
      })
    : null
await preparePlugin(dataRoot)
// This machine's own record (06 §3), cleaned on start and once a day.
const store = openStore(join(dataRoot, 'threads.db'))
store.sessions.settle()
store.cleanup()
const cleanup = setInterval(() => store.cleanup(), DAY_MS)
const scripted = process.env.ATORIE_THREADS_RUNNER === 'scripted'
// A compiled Companion has no Claude Code of its own inside: it runs the one installed.
const executable =
  process.env.ATORIE_CLAUDE_PATH || (editorURL ? Bun.which('claude') : null) || undefined
// Without one, the agents say how to install it when they are given a web page.
const browserPath = scripted ? null : await agentBrowserPath(dataRoot)
const realBrowsers = browserPath ? createBrowsers({ executable: browserPath, dataRoot }) : null
// Copied while the Companion starts, which does not wait: a hello after it names the command.
let agentCommand: string | undefined
void installAgentCommand({
  dataRoot,
  log: (line) => process.stderr.write(`${line}\n`)
}).then((place) => (agentCommand = place ?? undefined))
const companion = createCompanion({
  agentCommand: () => agentCommand,
  // Browser tests run a scripted stand-in: no login, no cost, the same reply every time.
  runner: scripted
    ? scriptedRunner(echoScript, {
        startMs: Number(process.env.ATORIE_THREADS_SCRIPT_START_MS ?? 0)
      })
    : claudeRunner({ executable }),
  executable,
  // The stand-in is always there and logged in, wherever Claude Code is or is not.
  ...(scripted
    ? {
        detectCLIs: async () => ({
          claude: { found: true, loggedIn: true, version: 'scripted' },
          codex: { found: false, loggedIn: false }
        })
      }
    : {}),
  // The browser tests have a conversation summarized without writing megabytes.
  compactOverBytes: Number(process.env.ATORIE_THREADS_COMPACT_OVER_BYTES) || undefined,
  browsers: scripted ? scriptedBrowsers(dataRoot) : realBrowsers,
  appGoneMs: remote ? REMOTE_AWAY_MS : undefined,
  workRoot,
  store,
  mcp: mcpURL ? { url: mcpURL, token: process.env.ATORIE_MCP_TOKEN || null } : null,
  served:
    served && remote
      ? { mcp: served.mcp, bridge: { ...served.bridge, url: `${remote.url}${BRIDGE_PATH}` } }
      : served
})
const server = startCompanionServer({
  token,
  port: Number.isInteger(requestedPort) && requestedPort > 0 ? requestedPort : 0,
  requestMs: remote ? MINUTE_MS : undefined,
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

const gate =
  remote && served && editorURL
    ? startRemoteGate({
        port: remote.port,
        login: remote.login,
        origin: new URL(editorURL).origin,
        companionPort: server.port,
        bridgePort: served.port
      })
    : null
// A service's output is kept in the system's log, where the token has no place.
if (remote) process.stderr.write(`[threads] reached at ${remote.url}${COMPANION_PATH}\n`)
else process.stdout.write(`${JSON.stringify({ ready: READY_PREFIX, port: server.port, token })}\n`)
process.stderr.write(
  `[threads] listening on ws://127.0.0.1:${server.port}${mcpURL ? `, agents edit through ${mcpURL}` : ''}${served ? `, serving the editor's tools at ${served.mcp.url}` : ''}\n`
)

/** Opens the editor, which pairs with this Companion from what follows `#`, then forgets it. */
function openEditor(url: string) {
  const pairing = `${url.replace(/\/$/, '')}/#atorie-companion=${server.port}.${token}`
  const opener: Partial<Record<NodeJS.Platform, string[]>> = {
    win32: ['cmd', '/c', 'start', ''],
    darwin: ['open']
  }
  const command = [...(opener[process.platform] ?? ['xdg-open']), pairing]
  // Shown either way: the browser that opens may not be the one the person works in.
  process.stderr.write(
    `[threads] To use this computer's Claude Code, open this in the browser you design in:\n\n  ${pairing}\n\n` +
      '[threads] Keep this window open while you work.\n'
  )
  try {
    Bun.spawn(command, { stdout: 'ignore', stderr: 'ignore', stdin: 'ignore' })
  } catch (error) {
    // No browser to open: the address above is enough.
    process.stderr.write(`[threads] could not open a browser: ${errorMessage(error)}\n`)
  }
}
/**
 * The Companion the desktop app carries and starts (fork, docs/07 §9.1): the app pairs with it by
 * reading its token, takes it along when the app updates, and stops it when it quits.
 */
const insideDesktop = process.env.ATORIE_COMPANION_IN_DESKTOP === '1'
// A Companion that started itself after an update keeps the pairing: the editor reconnects.
if (editorURL && !insideDesktop && !remote && process.env.ATORIE_COMPANION_RESTARTED !== '1')
  openEditor(editorURL)

/** Stops everything but the process, as quitting and updating both do. */
const stopAll = async () => {
  stopUpdating()
  clearInterval(cleanup)
  await gate?.stop()
  await companion.close()
  await server.stop()
  await served?.close()
  store.close()
}
// On a person's own machine it keeps itself up to date from the editor's server (fork).
const stopUpdating =
  editorURL && !insideDesktop && !remote
    ? startSelfUpdate({
        origin: new URL(editorURL).origin,
        busy: companion.busy,
        stop: stopAll,
        log: (line) => process.stderr.write(`${line}\n`)
      })
    : () => undefined
if (COMPANION_BUILD) process.stderr.write(`[threads] Companion build ${COMPANION_BUILD}\n`)

const shutdown = async () => {
  await stopAll()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
// The desktop app holds the other end of its input: the app gone, even without quitting, it stops.
if (insideDesktop) {
  process.stdin.on('end', () => void shutdown())
  process.stdin.resume()
}
