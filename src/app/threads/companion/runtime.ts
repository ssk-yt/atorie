import * as v from 'valibot'
import { reactive } from 'vue'

import { BACKOFF, backoffDelay } from '@open-pencil/std/timing'
import {
  helloResultSchema,
  PROTOCOL_VERSION,
  RPC_ERROR,
  RPCError,
  type HelloResult
} from '@open-pencil/threads/protocol'

import { DATA_HANDLERS } from '@/app/threads/live/data-handlers'

import { connectCompanion, type CompanionClient } from './client'

/** Where the dev server forwards to the Companion it started (`vite/threads.ts`). */
const DEV_COMPANION_PATH = '/__threads'

export type CompanionStatus = 'idle' | 'connecting' | 'connected' | 'unavailable' | 'mismatch'

export interface CompanionRuntime {
  status: CompanionStatus
  hello: HelloResult | null
  /** Why it is unavailable, for the hover text. */
  reason: string | null
  /** Counts connections made, so what listens on one can tell a new one came (03 §2.1). */
  connections: number
}

/** The connection to this machine's Companion, which the threads UI reads. */
export const companionRuntime = reactive<CompanionRuntime>({
  status: 'idle',
  hello: null,
  reason: null,
  connections: 0
})

let client: CompanionClient | null = null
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
  typeof __OPENFIGMA_THREADS_TOKEN__ === 'string' ? __OPENFIGMA_THREADS_TOKEN__ : null

/** The Companion this page can reach, or null when none was started for it. */
function companionEndpoint(): { url: string; token: string } | null {
  if (DEV_TOKEN === null) return null
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
  return {
    url: `${scheme}://${location.host}${DEV_COMPANION_PATH}`,
    token: DEV_TOKEN
  }
}

/** Whether this build can reach a Companion at all (the dev server starts one). */
export function companionConfigured(): boolean {
  return DEV_TOKEN !== null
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
  const endpoint = companionEndpoint()
  if (!endpoint) {
    companionRuntime.status = 'unavailable'
    companionRuntime.reason = 'この環境では Companion が起動していません'
    return null
  }
  companionRuntime.status = 'connecting'
  try {
    const connected = await connectCompanion(
      endpoint.url,
      endpoint.token,
      () => {
        client = null
        companionRuntime.status = 'unavailable'
        companionRuntime.reason = 'Companion との接続が切れました'
        reconnectLater(identity)
      },
      DATA_HANDLERS
    )
    const answer = await connected.request('companion.hello', {
      protocol: PROTOCOL_VERSION,
      appVersion: __OPENPENCIL_APP_VERSION__,
      peerId: identity.peerId,
      userName: identity.userName,
      documentIds: []
    })
    companionRuntime.hello = v.parse(helloResultSchema, answer)
    companionRuntime.status = 'connected'
    companionRuntime.reason = null
    client = connected
    attempts = 0
    companionRuntime.connections += 1
    return connected
  } catch (error) {
    const mismatch = error instanceof RPCError && error.code === RPC_ERROR.protocolMismatch
    companionRuntime.status = mismatch ? 'mismatch' : 'unavailable'
    const detail = error instanceof Error ? error.message : String(error)
    companionRuntime.reason = mismatch ? 'アプリと Companion の版が合いません' : detail
    reconnectLater(identity)
    return null
  }
}

/** The connection to the Companion, once `startCompanion` has made it. */
export function companionClient(): CompanionClient | null {
  return client
}
