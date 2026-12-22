import { hostname } from 'node:os'

import { claudeStatus } from '#threads/clis/claude'
import { createClaudeMCP, keepDisabledTools } from '#threads/clis/claude-mcp'
import { RPC_ERROR, RPCError } from '#threads/protocol/errors'
import {
  agentAccessToolsParamsSchema,
  helloParamsSchema,
  type CLIStatus,
  type HelloResult
} from '#threads/protocol/hello/schema'
import { APP_GONE_MS } from '#threads/protocol/locks'
import {
  companionUseEditorParamsSchema,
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
  type ThreadNotification
} from '#threads/protocol/schema'
import { threadsTakeoverParamsSchema } from '#threads/protocol/takeover/schema'
import type { Runner } from '#threads/runners/types'
import type { EditorBridge } from '#threads/server/editor-bridge'
import { COMPANION_BUILD } from '#threads/server/self-update'
import { MAX_FRAME_BYTES, type Connection, type MethodHandler } from '#threads/server/socket'
import type { ThreadsStore } from '#threads/store/db'
import type { DocumentChannel } from '#threads/threads/context'
import type { Peer } from '#threads/threads/locks'
import { DEFAULT_MAX_PARALLEL } from '#threads/threads/scheduler'
import { createThreadService, type ThreadServiceOptions } from '#threads/threads/service'
import { cachedReadOnlyTools } from '#threads/threads/tool-effects'
import * as v from 'valibot'

/** The Companion's own version, which `companion.hello` reports. */
/** The build of a Companion made for release, when it was made (fork, `self-update.ts`). */
export const COMPANION_VERSION = COMPANION_BUILD || '0.0.0'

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
  /**
   * An MCP server this Companion serves itself, and where an editor joins it
   * (`server/editor-bridge.ts`): what the agents edit through for an editor that has no MCP
   * server of its own, until an editor that has one says so (`companion.useEditor`).
   */
  served?: { mcp: NonNullable<ThreadServiceOptions['mcp']>; bridge: EditorBridge } | null
  /** What the agents look at web pages with, or null when this machine has no agent-browser. */
  browsers?: ThreadServiceOptions['browsers']
  /** Which OpenPencil tools only read; asked of the MCP server unless a test says. */
  readOnlyTools?: ThreadServiceOptions['readOnlyTools']
  permissionTimeoutMs?: number
  /** This machine's own record (06 §3); without it nothing outlives the process. */
  store?: ThreadsStore
  /** How long a run waits for a tab of its document to come back; tests shorten it. */
  appGoneMs?: number
  /** How long a runner must be silent before a takeover, and the takeover's wait; tests shorten them. */
  takeoverAfterMs?: number
  lockSettleMs?: number
  /** How long a conversation may grow before its CLI summarizes it, in bytes; tests shorten it. */
  compactOverBytes?: number
  /** Where the program a person's own coding agent starts is, once it is in place. */
  agentCommand?: () => string | undefined
  /** The Claude Code to look at, when it is not the `claude` on the PATH. */
  executable?: string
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
    (async () => ({
      claude: await claudeStatus(options.executable),
      codex: { found: false, loggedIn: false }
    }))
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
  const served = options.served ?? null
  let mcp = ownMCP ?? served?.mcp ?? null
  const connections = new Set<Connection>()
  const writers = new Map<string, Connection>()
  const subscribers = new Map<string, Set<Connection>>()
  // Who each tab is, as its hello said: a run's lock names the tab that asked for it (03 §2.7).
  const peers = new Map<Connection, Peer>()
  // Every page this process has run for, so a run is still known as this machine's after its
  // page reloads or another of its tabs asks.
  const ownPeers = new Set<string>()
  let peer: Peer = { peer: 'unknown', user: 'unknown' }
  const peerOf = (connection: Connection) => peers.get(connection) ?? peer
  /**
   * A request's params and who asks. In Cloud, the account it names, and the account's name as
   * the person: the lock shows that, not the name the page took for itself (03 §5.3).
   */
  const withAccount = <Params extends { account?: string; author?: string }>(
    params: Params,
    connection: Connection
  ): [Params, Peer] => {
    const who = peerOf(connection)
    if (!params.account) return [params, who]
    return [params, { ...who, account: params.account, user: params.author ?? who.user }]
  }

  // Runs whose document has no tab open wait for one (03 §2.1), until `APP_GONE_MS` has passed.
  const appGoneMs = options.appGoneMs ?? APP_GONE_MS
  const tabWaiters = new Map<
    string,
    { resolve: (channel: DocumentChannel) => void; reject: (error: Error) => void }[]
  >()
  const goneTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const gone = new Set<string>()
  // Documents whose tab said its threads are out of step with the room (offline, or just woken):
  // what they would write waits, as for a tab that left, until the tab subscribes again.
  const outOfStep = new Set<string>()

  /** The tab that writes a document's data now, if one is open and in step with the room. */
  const writerOf = (documentId: string) =>
    outOfStep.has(documentId) ? null : (writers.get(documentId) ?? null)

  function wentOutOfStep(documentId: string) {
    if (outOfStep.has(documentId)) return
    outOfStep.add(documentId)
    tabsLeft(documentId)
  }

  function awaitChannel(documentId: string): Promise<DocumentChannel> {
    if (gone.has(documentId))
      return Promise.reject(new RPCError(RPC_ERROR.badState, 'No tab has this document open'))
    return new Promise((resolve, reject) => {
      tabWaiters.set(documentId, [...(tabWaiters.get(documentId) ?? []), { resolve, reject }])
    })
  }

  /** A document's last tab left: its runs wait for another, for a while. */
  function tabsLeft(documentId: string) {
    clearTimeout(goneTimers.get(documentId))
    goneTimers.set(
      documentId,
      setTimeout(() => {
        goneTimers.delete(documentId)
        gone.add(documentId)
        const waiting = tabWaiters.get(documentId) ?? []
        tabWaiters.delete(documentId)
        for (const waiter of waiting)
          waiter.reject(new RPCError(RPC_ERROR.badState, 'No tab came back to this document'))
        service?.appGone(documentId)
      }, appGoneMs)
    )
  }

  /** A tab has the document again: what waited for one goes to it. */
  function tabCame(documentId: string, connection: Connection) {
    clearTimeout(goneTimers.get(documentId))
    goneTimers.delete(documentId)
    gone.delete(documentId)
    outOfStep.delete(documentId)
    const waiting = tabWaiters.get(documentId) ?? []
    tabWaiters.delete(documentId)
    for (const waiter of waiting) waiter.resolve(connection)
    void service
      ?.tabReturned(documentId)
      .catch((error: unknown) =>
        process.stderr.write(`[threads] could not release old locks: ${String(error)}\n`)
      )
  }

  const service = options.runner
    ? createThreadService({
        runner: options.runner,
        channel: writerOf,
        // A kept notification carries its number, for the tab to subscribe again from (03 §2.6).
        broadcast: (notification: ThreadNotification, seq?: number) => {
          const params = seq === undefined ? notification.params : { ...notification.params, seq }
          for (const connection of connections) connection.notify(notification.method, params)
        },
        workRoot: options.workRoot ?? '/tmp/atorie-threads',
        get mcp() {
          return mcp
        },
        cliStatus: async () => (await currentCLIs()).claude,
        readOnlyTools: options.readOnlyTools ?? cachedReadOnlyTools(() => mcp),
        browsers: options.browsers,
        store: options.store,
        permissionTimeoutMs: options.permissionTimeoutMs,
        get peer() {
          return peer
        },
        ownsPeer: (candidate) => ownPeers.has(candidate),
        awaitChannel,
        outOfStep: wentOutOfStep,
        takeoverAfterMs: options.takeoverAfterMs,
        lockSettleMs: options.lockSettleMs,
        compactOverBytes: options.compactOverBytes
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

  function agentProgram(): string {
    const program = options.agentCommand?.()
    if (!program) throw new RPCError(RPC_ERROR.badState, 'This Companion has no atorie mcp to add')
    return program
  }
  const agentAccess = () =>
    createClaudeMCP({ program: agentProgram(), executable: options.executable })

  const methods = new Map<string, MethodHandler>([
    // The person's own Claude Code gets headless Atorie, or loses it (fork, 03 §2.4).
    ['agentAccess.get', async () => ({ state: await agentAccess().state() })],
    ['agentAccess.add', async () => ({ state: await agentAccess().add() })],
    ['agentAccess.remove', async () => ({ state: await agentAccess().remove() })],
    [
      'agentAccess.setTools',
      async (params) => {
        const { disabledTools } = parse(agentAccessToolsParamsSchema, params)
        await keepDisabledTools(agentProgram(), disabledTools)
        return {}
      }
    ],
    [
      'companion.hello',
      async (params, connection): Promise<HelloResult> => {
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
        peers.set(connection, peer)
        ownPeers.add(hello.peerId)
        return {
          protocol: PROTOCOL_VERSION,
          companionVersion: COMPANION_VERSION,
          clis: await currentCLIs(),
          limits: {
            maxParallel: service?.scheduler.ceiling ?? DEFAULT_MAX_PARALLEL,
            maxFrameBytes: MAX_FRAME_BYTES
          },
          machine: hostname(),
          platform: process.platform,
          agentCommand: options.agentCommand?.(),
          bridge: served && !ownMCP ? served.bridge : undefined
        }
      }
    ],
    [
      'companion.useBridge',
      () => {
        // An editor without an MCP server of its own joins this Companion's (`hello.bridge`).
        if (!served || ownMCP) throw new RPCError(RPC_ERROR.invalidInput, 'No bridge to use')
        mcp = served.mcp
        return { using: 'bridge' }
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
        if (!writers.has(documentId)) {
          writers.set(documentId, connection)
          tabCame(documentId, connection)
        } else if (outOfStep.has(documentId)) {
          // Its tab is back in step with the room: what waited goes now.
          const writer = writers.get(documentId)
          if (writer) tabCame(documentId, writer)
        }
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
    [
      'threads.create',
      (params, connection) =>
        threads().create(...withAccount(parse(threadsCreateParamsSchema, params), connection))
    ],
    [
      'threads.send',
      (params, connection) =>
        threads().send(...withAccount(parse(threadsSendParamsSchema, params), connection))
    ],
    [
      'threads.takeover',
      (params, connection) =>
        threads().takeover(...withAccount(parse(threadsTakeoverParamsSchema, params), connection))
    ],
    [
      'threads.interrupt',
      (params) => threads().interrupt(parse(threadsInterruptParamsSchema, params).id)
    ],
    ['threads.interruptAll', () => threads().interruptAll()],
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
    /** Whether a thread runs or waits now, which an update waits for (fork, `self-update.ts`). */
    busy: () => service?.busy() ?? false,
    /** Ends every thread's CLI, as the Companion stops. */
    close: () => {
      for (const timer of goneTimers.values()) clearTimeout(timer)
      goneTimers.clear()
      return service?.closeAll() ?? Promise.resolve()
    },
    onConnect(connection: Connection) {
      connections.add(connection)
    },
    onDisconnect(connection: Connection) {
      connections.delete(connection)
      peers.delete(connection)
      for (const [documentId, set] of subscribers) {
        set.delete(connection)
        // The writer left: the oldest tab still showing the document takes over.
        if (writers.get(documentId) === connection) {
          const next = set.values().next()
          if (next.done) {
            writers.delete(documentId)
            tabsLeft(documentId)
          } else writers.set(documentId, next.value)
        }
      }
    }
  }
}
