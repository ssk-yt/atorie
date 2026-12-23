import { useDocumentVisibility, useEventListener } from '@vueuse/core'
import * as v from 'valibot'
import { reactive, watch } from 'vue'

import { errorMessage } from '@open-pencil/std/errors'
import { BACKOFF, backoffDelay, DEADLINE_MS } from '@open-pencil/std/timing'
import {
  clisChooseResultSchema,
  cliNameSchema,
  cliStatusesSchema,
  helloResultSchema,
  PROTOCOL_VERSION,
  RPC_ERROR,
  RPCError,
  type CLIName,
  type CLIPlace,
  type HelloResult
} from '@open-pencil/threads/protocol'

import { isTauri } from '@/app/tauri/env'
import { noteFrameBytes } from '@/app/threads/live/carry'
import { DATA_HANDLERS } from '@/app/threads/live/data-handlers'

import { connectCompanion, type CompanionClient } from './client'
import { editorMCP, editorStartsMCP, pairedCompanion, pairWithDesktopCompanion } from './pairing'
import { findRemoteCompanion, remoteCompanion } from './remote'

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
   * Where threads run: on this computer, with a Companion paired with this browser, beside the
   * server the editor is opened from, or on another machine of the person's. Null until a
   * Companion answers.
   */
  place: Endpoint['at'] | null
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

/** Why the account's Companion on another machine does not answer, and what helps. */
export const REMOTE_UNREACHED =
  'この端末を Tailscale につなぐと、ここからエージェントに指示を送れます'

let client: CompanionClient | null = null
/** Who this page said it was in its hello, to say it again when asking what changed. */
let helloIdentity: { peerId: string; userName: string } | null = null
/** A hello asked again and not answered yet; see `recheckCompanion`. */
let rechecking: Promise<void> | null = null
let watchingFocus = false
/** Failed tries since the last connection, for how long the next waits. */
let attempts = 0
let retry: ReturnType<typeof setTimeout> | null = null
let watchingReturn = false

/**
 * A phone stops the page while it is locked, and the connection with it: coming back, the page
 * connects at once rather than at the next try, up to half a minute later.
 */
function connectOnReturn(identity: { peerId: string; userName: string }) {
  if (watchingReturn) return
  watchingReturn = true
  watch(useDocumentVisibility(), (visibility) => {
    if (visibility !== 'visible' || !retry) return
    clearTimeout(retry)
    retry = null
    attempts = 0
    void startCompanion(identity)
  })
}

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

/** `remote`: on another machine of the person's, reached over their tailnet (`remote.ts`). */
type Endpoint = { url: string; token: string; at: 'own' | 'server' | 'remote' }

/**
 * The Companion this page can reach, or null when there is none for it: one paired on this
 * machine first (`pairing.ts`), else the one the dev server started, else the account's own on
 * another machine.
 */
async function companionEndpoint(): Promise<Endpoint | null> {
  const paired = pairedCompanion()
  if (paired) return { url: `ws://127.0.0.1:${paired.port}`, token: paired.token, at: 'own' }
  if (DEV_TOKEN === null) {
    const remote = await findRemoteCompanion()
    return remote && { ...remote, at: 'remote' }
  }
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
  return {
    url: `${scheme}://${location.host}${DEV_COMPANION_PATH}`,
    token: DEV_TOKEN,
    at: 'server'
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
 * Whether this page can direct agents at all, and so shows where to write to them: one with a
 * Companion of its own, connected or not, or one that has reached the account's on another machine.
 */
export function directsAgents(): boolean {
  return companionConfigured() || remoteCompanion.reached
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
  const endpoint = await companionEndpoint()
  if (!endpoint) {
    companionRuntime.status = 'none'
    companionRuntime.reason = 'この PC の Companion とまだつないでいません'
    // The desktop app finds a Companion started after it, once it has kept its token.
    if (isTauri()) reconnectLater(identity)
    return null
  }
  let connected: CompanionClient | null = null
  try {
    connected = await connectCompanion(
      endpoint.url,
      endpoint.token,
      () => {
        // One that failed before it was taken up is tried again below.
        if (client !== connected) return
        client = null
        companionRuntime.bridge = null
        companionRuntime.status = 'unavailable'
        companionRuntime.reason = LOST_REASON[endpoint.at]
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
    const bridge = editorStartsMCP() ? null : (companionRuntime.hello.bridge ?? null)
    const mcp = endpoint.at === 'own' && !bridge ? editorMCP() : null
    if (bridge) await connected.request('companion.useBridge', {})
    else if (mcp) await connected.request('companion.useEditor', mcp)
    companionRuntime.bridge = bridge
    companionRuntime.status = 'connected'
    companionRuntime.reason = null
    companionRuntime.place = endpoint.at
    if (endpoint.at === 'remote') remoteCompanion.reached = true
    client = connected
    attempts = 0
    connected.on('companion.clis', noteCLIs)
    if (endpoint.at === 'remote') connectOnReturn(identity)
    companionRuntime.connections += 1
    watchFocus()
    return connected
  } catch (error) {
    connected?.close()
    const mismatch = error instanceof RPCError && error.code === RPC_ERROR.protocolMismatch
    companionRuntime.status = mismatch ? 'mismatch' : 'unavailable'
    const detail = errorMessage(error)
    companionRuntime.reason = failureReason(mismatch, endpoint.at, detail)
    reconnectLater(identity)
    if (endpoint.at === 'remote') connectOnReturn(identity)
    return null
  }
}

const LOST_REASON: Record<Endpoint['at'], string> = {
  own: 'このパソコンの Companion との接続が切れました。デスクトップ版の Atorie を開き直してください',
  server: 'Companion との接続が切れました',
  remote: REMOTE_UNREACHED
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

const CLIS = cliNameSchema.options

/** Whether the Companion found a CLI installed and logged in when last asked. */
export function cliReady(cli: CLIName): boolean {
  const status = companionRuntime.hello?.clis[cli]
  return Boolean(status?.found && status.loggedIn)
}

/** The CLIs a thread can run on here. */
export const readyCLIs = (): CLIName[] => CLIS.filter(cliReady)

const clisSchema = v.object({ clis: cliStatusesSchema })

/** What a CLI that took its time is, which came after the hello. */
function noteCLIs(params: unknown) {
  const parsed = v.safeParse(clisSchema, params)
  if (parsed.success && companionRuntime.hello) companionRuntime.hello.clis = parsed.output.clis
}

/**
 * Has threads run on Windows' own CLI or on the one inside WSL, which the Companion keeps. WSL may
 * have to start first.
 */
export async function chooseCLI(cli: CLIName, place: CLIPlace) {
  const answer = await client?.request('clis.choose', { cli, place }, DEADLINE_MS.transfer)
  const { status } = v.parse(clisChooseResultSchema, answer)
  if (companionRuntime.hello) companionRuntime.hello.clis[cli] = status
}

/**
 * Asks the Companion again what it finds of the CLIs, as after the person installs one or logs in
 * from a terminal: the Companion looks again at a CLI it last found missing or logged out.
 */
export function recheckCompanion(): Promise<void> {
  const connected = client
  const identity = helloIdentity
  if (!connected || !identity) return Promise.resolve()
  rechecking ??= (async () => {
    try {
      const answer = await connected.request('companion.hello', helloParams(identity))
      if (client !== connected) return
      const hello = v.parse(helloResultSchema, answer)
      // One still being looked at stays as it was, until `companion.clis` says.
      companionRuntime.hello = {
        ...hello,
        clis: { ...companionRuntime.hello?.clis, ...hello.clis }
      }
    } finally {
      rechecking = null
    }
  })()
  return rechecking
}

/** Coming back to the window, as from the terminal a CLI was set up in, asks again. */
function watchFocus() {
  if (watchingFocus) return
  watchingFocus = true
  useEventListener(window, 'focus', () => {
    if (readyCLIs().length < CLIS.length) void recheckCompanion().catch(() => undefined)
  })
}

/** Why connecting failed, as the status's hover text says it. */
function failureReason(mismatch: boolean, at: Endpoint['at'], detail: string): string {
  if (mismatch) return 'アプリと Companion の版が合いません'
  if (at === 'remote') return REMOTE_UNREACHED
  if (at === 'own')
    return `このパソコンの Companion に繋がりません。デスクトップ版の Atorie を開き直してください(${detail})`
  return detail
}

/** The connection to the Companion, once `startCompanion` has made it. */
export function companionClient(): CompanionClient | null {
  return client
}
