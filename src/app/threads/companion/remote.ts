import { isClient } from '@vueuse/core'
import * as v from 'valibot'
import { reactive } from 'vue'

import { DEADLINE_MS } from '@open-pencil/std/timing'

import { isTauri } from '@/app/tauri/env'

/*
 * The Companion a person keeps running on another machine of theirs, for a device with none of its
 * own, as a phone (fork, docs/07 §9.1). Cloud tells its address and token to their account alone,
 * and the address answers only inside their tailnet. Nothing of it is kept on this device.
 */

/** Where the deployed Worker answers (`packages/cloud/deploy/atorie/worker.ts`). */
const REMOTE_PATH = '/api/atorie/companion'

const remoteSchema = v.object({
  url: v.pipe(v.string(), v.startsWith('wss://')),
  token: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/))
})
export type RemoteCompanion = v.InferOutput<typeof remoteSchema>

/** Whether this account has one, and whether this page has reached it. */
export const remoteCompanion = reactive({ known: false, reached: false })

let asked: Promise<RemoteCompanion | null> | null = null

async function ask(): Promise<RemoteCompanion | null> {
  const response = await fetch(REMOTE_PATH, {
    cache: 'no-store',
    signal: AbortSignal.timeout(DEADLINE_MS.request)
  })
  // No account, not theirs, or a server that knows of none: this page has no Companion.
  if (!response.ok) return null
  const parsed = v.safeParse(remoteSchema, await response.json().catch(() => null))
  return parsed.success ? parsed.output : null
}

/**
 * The signed-in account's remote Companion, or null. Asked once for a page, signing in loads the
 * page anew; an answer that never came, as offline, is asked for again.
 */
export function findRemoteCompanion(): Promise<RemoteCompanion | null> {
  if (!isClient || isTauri() || import.meta.env.DEV) return Promise.resolve(null)
  asked ??= ask().then(
    (found) => {
      remoteCompanion.known = found !== null
      return found
    },
    () => {
      asked = null
      return null
    }
  )
  return asked
}
