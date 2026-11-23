import { hostname } from 'node:os'

import { claudeStatus } from '#threads/clis/claude'
import { RPC_ERROR, RPCError } from '#threads/protocol/errors'
import {
  companionUseEditorParamsSchema,
  helloParamsSchema,
  modelsListParamsSchema,
  permissionRespondParamsSchema,
  PROTOCOL_VERSION,
  settingsSetParamsSchema,
  threadsTypingParamsSchema,
  uiFocusParamsSchema,
  threadsCreateParamsSchema,
  threadsInterruptParamsSchema,
  threadsRewindParamsSchema,
  threadsSendParamsSchema,
  type CLIStatus,
  type HelloResult,
  type ThreadNotification
} from '#threads/protocol/schema'
import type { Runner } from '#threads/runners/types'
import type { Connection, MethodHandler } from '#threads/server/socket'
import type { ThreadsStore } from '#threads/store/db'
import { DEFAULT_MAX_PARALLEL } from '#threads/threads/scheduler'
import { createThreadService, type ThreadServiceOptions } from '#threads/threads/service'
import { cachedReadOnlyTools } from '#threads/threads/tool-effects'
import * as v from 'valibot'

/** The Companion's own version, which `companion.hello` reports. */
export const COMPANION_VERSION = '0.0.0'

const subscribeParamsSchema = v.object({
  documentId: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  /** The last event the tab saw, after a reconnect: it is sent what came since. */
  since: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0)))
})

export interface CompanionOptions {
  /** How the CLIs on this machine are found; tests replace it. */
  detectCLIs?: () => Promise<{ claude: CLIStatus; codex: CLIStatus }>
  /** What runs a thread's turn; tests and the mock use the scripted runner. */
  runner?: Runner
  workRoot?: string
  mcp?: ThreadServiceOptions['mcp']
  /** Which OpenPencil tools only read; asked of the MCP server unless a test says. */
  readOnlyTools?: ThreadServiceOptions['readOnlyTools']
  permissionTimeoutMs?: number
  /** This machine's own record (06 §3); without it nothing outlives the process. */
  store?: ThreadsStore
}

function parse<T extends v.GenericSchema>(schema: T, params: unknown): v.InferOutput<T> {
  const parsed = v.safeParse(schema, params)
  if (!parsed.success)
    throw new RPCError(RPC_ERROR.invalidInput, 'Invalid params', v.flatten(parsed.issues).nested)
  return parsed.output
}

/**
 * The Companion's state for its connected tabs: which tab writes each document's shared data
 * (the first to subscribe, 03 §2.1), and the JSON-RPC methods the app may call (03 §2.4).
 */
export function createCompanion(options: CompanionOptions = {}) {
  // Codex is out of scope for now (03 §3.3): it is always reported missing.
  const detectCLIs =
    options.detectCLIs ??
    (async () => ({ claude: await claudeStatus(), codex: { found: false, loggedIn: false } }))
  // What the CLIs were when last looked at; a missing or logged-out one is looked at again.
  let clis: Promise<{ claude: CLIStatus; codex: CLIStatus }> | null = null
  const currentCLIs = async () => {
    const known = clis ? await clis : null
    if (known?.claude.found && known.claude.loggedIn) return known
    clis = detectCLIs()
    return clis
  }
  // The MCP server the agents edit through: the one the Companion was started with, or else the
  // one the app says its editor uses (`companion.useEditor`), as on a person's own machine.
  const ownMCP = options.mcp ?? null
  let mcp = ownMCP
  const connections = new Set<Connection>()
  const writers = new Map<string, Connection>()
  const subscribers = new Map<string, Set<Connection>>()
  let peer = { peer: 'unknown', user: 'unknown' }

  const service = options.runner
    ? createThreadService({
        runner: options.runner,
        channel: (documentId) => writers.get(documentId) ?? null,
        // A kept notification carries its number, for the tab to subscribe again from (03 §2.6).
        broadcast: (notification: ThreadNotification, seq?: number) => {
          const params = seq === undefined ? notification.params : { ...notification.params, seq }
          for (const connection of connections) connection.notify(notification.method, params)
        },
        workRoot: options.workRoot ?? '/tmp/openfigma-threads',
        get mcp() {
          return mcp
        },
        cliStatus: async () => (await currentCLIs()).claude,
        readOnlyTools: options.readOnlyTools ?? cachedReadOnlyTools(() => mcp),
        store: options.store,
        permissionTimeoutMs: options.permissionTimeoutMs,
        get peer() {
          return peer
        }
      })
    : null

  function threads() {
    if (!service)
      throw new RPCError(RPC_ERROR.cliMissing, 'No runner is configured', {
        cli: 'claude',
        loggedIn: false
      })
    return service
  }

  const methods = new Map<string, MethodHandler>([
    [
      'companion.hello',
      async (params): Promise<HelloResult> => {
        const hello = parse(helloParamsSchema, params)
        if (hello.protocol !== PROTOCOL_VERSION) {
          throw new RPCError(
            RPC_ERROR.protocolMismatch,
            'The app and the Companion speak different protocol versions',
            {
              app: hello.protocol,
              companion: PROTOCOL_VERSION
            }
          )
        }
        peer = { peer: hello.peerId, user: hello.userName }
        return {
          protocol: PROTOCOL_VERSION,
          companionVersion: COMPANION_VERSION,
          clis: await currentCLIs(),
          limits: { maxParallel: service?.scheduler.ceiling ?? DEFAULT_MAX_PARALLEL },
          machine: hostname(),
          platform: process.platform
        }
      }
    ],
    [
      'companion.useEditor',
      (params) => {
        const editor = parse(companionUseEditorParamsSchema, params)
        if (ownMCP) return { using: 'own' }
        mcp = { url: editor.mcpUrl, token: editor.mcpToken }
        return { using: 'editor' }
      }
    ],
    [
      'threads.subscribe',
      (params, connection) => {
        const { documentId, since } = parse(subscribeParamsSchema, params)
        const set = subscribers.get(documentId) ?? new Set()
        set.add(connection)
        subscribers.set(documentId, set)
        if (!writers.has(documentId)) writers.set(documentId, connection)
        // A tab opened (or reloaded) while a run waits on the person still shows the box, and
        // the usage limits as last reported.
        for (const request of service?.openRequests(documentId) ?? [])
          connection.notify(request.method, request.params)
        for (const limit of service?.limits() ?? []) connection.notify(limit.method, limit.params)
        if (since !== undefined)
          for (const event of service?.eventsSince(documentId, since) ?? [])
            connection.notify(event.method, event.params)
        return {
          writer: writers.get(documentId) === connection,
          cursor: service?.latestEvent(documentId) ?? 0
        }
      }
    ],
    ['threads.create', (params) => threads().create(parse(threadsCreateParamsSchema, params))],
    ['threads.send', (params) => threads().send(parse(threadsSendParamsSchema, params))],
    [
      'threads.interrupt',
      (params) => threads().interrupt(parse(threadsInterruptParamsSchema, params).id)
    ],
    ['threads.rewind', (params) => threads().rewind(parse(threadsRewindParamsSchema, params).id)],
    ['skills.list', () => threads().skills()],
    ['threads.typing', (params) => threads().typing(parse(threadsTypingParamsSchema, params))],
    ['ui.focus', (params) => threads().focus(parse(uiFocusParamsSchema, params))],
    ['settings.get', () => ({ settings: { maxParallel: threads().scheduler.ceiling } })],
    [
      'settings.set',
      (params) => {
        // Kept in the store's settings, for the next start.
        const { maxParallel } = parse(settingsSetParamsSchema, params)
        if (maxParallel !== undefined) threads().setMaxParallel(maxParallel)
        return { settings: { maxParallel: threads().scheduler.ceiling } }
      }
    ],
    [
      'models.list',
      (params) => {
        // Codex is not wired yet (03 §3.3): it offers nothing.
        if (parse(modelsListParamsSchema, params).cli !== 'claude') return { models: [] }
        return threads().models()
      }
    ],
    [
      'permission.respond',
      (params) => threads().respondPermission(parse(permissionRespondParamsSchema, params))
    ]
  ])

  return {
    methods,
    /** Ends every thread's CLI, as the Companion stops. */
    close: () => service?.closeAll() ?? Promise.resolve(),
    onConnect(connection: Connection) {
      connections.add(connection)
    },
    onDisconnect(connection: Connection) {
      connections.delete(connection)
      for (const [documentId, set] of subscribers) {
        set.delete(connection)
        // The writer left: the oldest tab still showing the document takes over.
        if (writers.get(documentId) === connection) {
          const next = set.values().next()
          if (next.done) writers.delete(documentId)
          else writers.set(documentId, next.value)
        }
      }
    }
  }
}
