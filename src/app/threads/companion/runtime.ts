import { useEventListener } from '@vueuse/core'
import * as v from 'valibot'
import { reactive } from 'vue'

import { errorMessage } from '@open-pencil/std/errors'
import { BACKOFF, backoffDelay } from '@open-pencil/std/timing'
import {
  helloResultSchema,
  PROTOCOL_VERSION,
  RPC_ERROR,
  RPCError,
  type HelloResult
} from '@open-pencil/threads/protocol'

import { isTauri } from '@/app/tauri/env'
import { noteFrameBytes } from '@/app/threads/live/carry'
import { DATA_HANDLERS } from '@/app/threads/live/data-handlers'

import { connectCompanion, type CompanionClient } from './client'
import { editorMCP, editorStartsMCP, pairedCompanion, pairWithDesktopCompanion } from './pairing'

/** Where the dev server forwards to the Companion it started (`vite/threads.ts`). */
const DEV_COMPANION_PATH = '/__threads'

/** `none`: this browser was never paired with a Companion, and no server started one for it. */
export type CompanionStatus =
  | 'idle'
  | 'none'
  | 'connecting'
  | 'connected'
  | 'unavailable'
  | 'mismatch'

export interface CompanionRuntime {
  status: CompanionStatus
  hello: HelloResult | null
  /** Why it is unavailable, for the hover text. */
  reason: string | null
  /** Counts connections made, so what listens on one can tell a new one came (03 §2.1). */
  connections: number
  /**
   * Where threads run: on this computer, with a Companion paired with this browser, or beside the
   * server the editor is opened from. Null until a Companion answers.
   */
  place: 'own' | 'server' | null
  /**
   * The MCP server the Companion serves, which this editor joins for its agents to edit through
   * (`bridge.ts`): an editor opened from the web has none of its own. Null when it has, or the
   * Companion serves none.
   */
  bridge: NonNullable<HelloResult['bridge']> | null
}

/** The connection to this machine's Companion, which the threads UI reads. */
export const companionRuntime = reactive<CompanionRuntime>({
  status: 'idle',
  hello: null,
  reason: null,
  connections: 0,
  place: null,
  bridge: null
})

let client: CompanionClient | null = null
/** Who this page said it was in its hello, to say it again when asking what changed. */
let helloIdentity: { peerId: string; userName: string } | null = null
/** A hello asked again and not answered yet; see `recheckCompanion`. */
let rechecking: Promise<void> | null = null
let watchingFocus = false
/** Failed tries since the last connection, for how long the next waits. */
let attempts = 0
let retry: ReturnType<typeof setTimeout> | null = null

/**
 * Tries again after a lost or failed connection, waiting longer each time (03 §2.1: the app
 * reconnects and subscribes again). A version mismatch is not tried again: only an update helps.
 */
function reconnectLater(identity: { peerId: string; userName: string }) {
  if (retry || companionRuntime.status === 'mismatch') return
  retry = setTimeout(
    () => {
      retry = null
      void startCompanion(identity)
    },
    backoffDelay(attempts, BACKOFF.reconnect)
  )
  attempts += 1
}

/** The dev server's Companion token; undefined where no build defines it, as in unit tests. */
const DEV_TOKEN: string | null =
  typeof __ATORIE_THREADS_TOKEN__ === 'string' ? __ATORIE_THREADS_TOKEN__ : null

/**
 * The Companion this page can reach, or null when none was started for it: one paired on this
 * machine first (`pairing.ts`), else the one the dev server started.
 */
function companionEndpoint(): { url: string; token: string; own: boolean } | null {
  const paired = pairedCompanion()
  if (paired) return { url: `ws://127.0.0.1:${paired.port}`, token: paired.token, own: true }
  if (DEV_TOKEN === null) return null
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
  return {
    url: `${scheme}://${location.host}${DEV_COMPANION_PATH}`,
    token: DEV_TOKEN,
    own: false
  }
}

/** Whether this page can reach a Companion at all: one paired here, or the dev server's. */
export function companionConfigured(): boolean {
  return pairedCompanion() !== null || DEV_TOKEN !== null
}

/** Whether this browser has no Companion to connect to, before or after it tried. */
export function companionMissing(): boolean {
  const { status } = companionRuntime
  return status === 'none' || (status === 'idle' && !companionConfigured())
}

/**
 * Connects to the Companion once and says hello (03 §2.4 `companion.hello`). Safe to call more
 * than once: later calls return the same connection.
 */
export async function startCompanion(identity: {
  peerId: string
  userName: string
}): Promise<CompanionClient | null> {
  if (client) return client
  if (companionRuntime.status === 'connecting') return null
  companionRuntime.status = 'connecting'
  await pairWithDesktopCompanion()
  const endpoint = companionEndpoint()
  if (!endpoint) {
    companionRuntime.status = 'none'
    companionRuntime.reason = 'この PC の Companion とまだつないでいません'
    // The desktop app finds a Companion started after it, once it has kept its token.
    if (isTauri()) reconnectLater(identity)
    return null
  }
  try {
    const connected = await connectCompanion(
      endpoint.url,
      endpoint.token,
      () => {
        client = null
        companionRuntime.bridge = null
        companionRuntime.status = 'unavailable'
        companionRuntime.reason = endpoint.own
          ? 'このパソコンの Companion との接続が切れました。atorie-companion が動いているか確かめてください'
          : 'Companion との接続が切れました'
        reconnectLater(identity)
      },
      DATA_HANDLERS
    )
    const answer = await connected.request('companion.hello', helloParams(identity))
    companionRuntime.hello = v.parse(helloResultSchema, answer)
    noteFrameBytes(companionRuntime.hello.limits.maxFrameBytes ?? null)
    helloIdentity = identity
    // A Companion on this machine edits through the editor's own MCP server, wherever it is; an
    // editor without one, opened from the web, joins the one the Companion serves.
    const bridge =
      endpoint.own && !editorStartsMCP() ? (companionRuntime.hello.bridge ?? null) : null
    const mcp = endpoint.own && !bridge ? editorMCP() : null
    if (bridge) await connected.request('companion.useBridge', {})
    else if (mcp) await connected.request('companion.useEditor', mcp)
    companionRuntime.bridge = bridge
    companionRuntime.status = 'connected'
    companionRuntime.reason = null
    companionRuntime.place = endpoint.own ? 'own' : 'server'
    client = connected
    attempts = 0
    companionRuntime.connections += 1
    watchFocus()
    return connected
  } catch (error) {
    const mismatch = error instanceof RPCError && error.code === RPC_ERROR.protocolMismatch
    companionRuntime.status = mismatch ? 'mismatch' : 'unavailable'
    const detail = errorMessage(error)
    companionRuntime.reason = failureReason(mismatch, endpoint.own, detail)
    reconnectLater(identity)
    return null
  }
}

function helloParams(identity: { peerId: string; userName: string }) {
  return {
    protocol: PROTOCOL_VERSION,
    appVersion: __OPENPENCIL_APP_VERSION__,
    peerId: identity.peerId,
    userName: identity.userName,
    documentIds: []
  }
}

/** Whether the Companion found Claude Code installed and logged in when last asked. */
export function claudeReady(): boolean {
  const claude = companionRuntime.hello?.clis.claude
  return Boolean(claude?.found && claude.loggedIn)
}

/**
 * Asks the Companion again what it finds of Claude Code, as after the person installs it or logs
 * in from a terminal: the Companion looks again at a CLI it last found missing or logged out.
 */
export function recheckCompanion(): Promise<void> {
  const connected = client
  const identity = helloIdentity
  if (!connected || !identity) return Promise.resolve()
  rechecking ??= (async () => {
    try {
      const answer = await connected.request('companion.hello', helloParams(identity))
      if (client === connected) companionRuntime.hello = v.parse(helloResultSchema, answer)
    } finally {
      rechecking = null
    }
  })()
  return rechecking
}

/** Coming back to the window, as from the terminal Claude Code was set up in, asks again. */
function watchFocus() {
  if (watchingFocus) return
  watchingFocus = true
  useEventListener(window, 'focus', () => {
    if (!claudeReady()) void recheckCompanion().catch(() => undefined)
  })
}

/** Why connecting failed, as the status's hover text says it. */
function failureReason(mismatch: boolean, own: boolean, detail: string): string {
  if (mismatch) return 'アプリと Companion の版が合いません'
  if (own)
    return `このパソコンの Companion に繋がりません。atorie-companion を起動してください(${detail})`
  return detail
}

/** The connection to the Companion, once `startCompanion` has made it. */
export function companionClient(): CompanionClient | null {
  return client
}
