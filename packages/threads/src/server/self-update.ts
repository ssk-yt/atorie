import { spawn } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { chmod, rename, rm, writeFile } from 'node:fs/promises'

import { isValid, toUint8Array } from 'js-base64'
import * as v from 'valibot'

import { errorMessage } from '@open-pencil/std/errors'
import { MINUTE_MS, SECOND_MS, sleep } from '@open-pencil/std/timing'

/*
 * The Companion on a person's own machine keeps itself up to date (fork, docs/07 §9.1): it asks
 * the editor's server every half minute which build is current, and when that is not itself, it
 * fetches it,
 * checks it was signed with Atorie's key, and once no thread is running stops, puts the new
 * build in its own place, and starts it. The editor connects again on its own.
 */

/** When this build was made, set when the executable is compiled (`build.ts`); empty otherwise. */
export const COMPANION_BUILD = process.env.ATORIE_COMPANION_BUILD ?? ''

/** Atorie's release key, whose private half signs every build's manifest. */
const RELEASE_KEY = createPublicKey(`-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAtKBdeF+px2Rq7BAZt/A48MfC+sB0F+xhws2tZQ/cbuE=
-----END PUBLIC KEY-----`)

/** Where the server keeps the newest build's manifest. */
export const MANIFEST_PATH = '/downloads/companion.json'

/** How soon after starting, and how often after, it asks which build is current. */
const FIRST_CHECK_MS = 5 * SECOND_MS
const CHECK_EVERY_MS = 30 * SECOND_MS
const BUSY_RETRY_MS = 30 * SECOND_MS
/** After a build failed to fetch or check, how long before it is fetched again: it is large. */
const FAILED_RETRY_MS = 10 * MINUTE_MS

const manifestSchema = v.object({
  /** The signed part, as the text that was signed. */
  payload: v.string(),
  /** Its Ed25519 signature, in base64. */
  signature: v.string()
})

const payloadSchema = v.object({
  build: v.pipe(v.string(), v.isoTimestamp()),
  files: v.record(
    v.string(),
    v.object({
      path: v.pipe(v.string(), v.startsWith('/downloads/')),
      sha256: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)),
      size: v.pipe(v.number(), v.integer(), v.minValue(1))
    })
  )
})
export type ReleasePayload = v.InferOutput<typeof payloadSchema>

/** This machine's build, as a manifest names it: `win32-x64`, `darwin-arm64`. */
export const BUILD_TARGET = `${process.platform}-${process.arch}`

/** The manifest's payload, if its signature is Atorie's; null for anything else. */
export function verifiedPayload(text: string, key = RELEASE_KEY): ReleasePayload | null {
  const manifest = v.safeParse(v.pipe(v.string(), v.parseJson(), manifestSchema), text)
  if (!manifest.success) return null
  const { payload, signature } = manifest.output
  if (!isValid(signature)) return null
  const signed = verify(null, Buffer.from(payload), key, toUint8Array(signature))
  if (!signed) return null
  const parsed = v.safeParse(v.pipe(v.string(), v.parseJson(), payloadSchema), payload)
  return parsed.success ? parsed.output : null
}

/**
 * Whether `build`, the current one, is not this one: newer, or older as when a release is taken
 * back. A Companion not built for release keeps itself.
 */
export function isOtherBuild(build: string, current = COMPANION_BUILD): boolean {
  return current !== '' && build !== current
}

export type SelfUpdateOptions = {
  /** The editor's server, which keeps the builds. */
  origin: string
  /** Whether a thread runs or waits now, which the update does not cut off. */
  busy: () => boolean
  /** Stops the Companion's server and threads, so the new build can take its port. */
  stop: () => Promise<void>
  log: (line: string) => void
}

/**
 * Asks which build is current soon after starting and every half minute, and puts another in
 * place. Only for an executable built for release; returns how to stop checking.
 */
export function startSelfUpdate(options: SelfUpdateOptions): () => void {
  if (!COMPANION_BUILD) return () => undefined
  const exe = process.execPath
  // What the last update left behind: Windows keeps a running executable, so it was set aside.
  void rm(`${exe}.old`, { force: true }).catch(() => undefined)
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const later = (ms: number) => {
    if (!stopped) timer = setTimeout(() => void check(), ms)
  }
  const check = async () => {
    let payload: ReleasePayload | null = null
    try {
      payload = await currentRelease(options.origin)
    } catch (error) {
      // The server did not answer, as when offline: ask again as usual.
      options.log(`[update] could not ask which Companion is current: ${errorMessage(error)}`)
    }
    const file = payload?.files[BUILD_TARGET]
    if (!payload || !file || !isOtherBuild(payload.build)) return later(CHECK_EVERY_MS)
    try {
      await fetchBuild(options.origin, file, exe)
    } catch (error) {
      options.log(`[update] could not fetch Companion ${payload.build}: ${errorMessage(error)}`)
      return later(FAILED_RETRY_MS)
    }
    if (stopped) return
    options.log(`[update] Companion ${payload.build} is ready; it starts once no thread runs`)
    while (options.busy()) await sleep(BUSY_RETRY_MS)
    await swap(exe, options)
  }
  later(FIRST_CHECK_MS)
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
  }
}

/** The current build's payload, if the server names one signed with Atorie's key. */
async function currentRelease(origin: string): Promise<ReleasePayload | null> {
  const response = await fetch(new URL(MANIFEST_PATH, origin), { cache: 'no-store' })
  if (!response.ok) return null
  const payload = verifiedPayload(await response.text())
  if (!payload) throw new Error('the manifest is not signed with Atorie’s key')
  return payload
}

/** Fetches a build beside this executable (`.new`), checked against what the manifest says. */
async function fetchBuild(
  origin: string,
  file: ReleasePayload['files'][string],
  exe: string
): Promise<void> {
  const download = await fetch(new URL(file.path, origin))
  if (!download.ok) throw new Error(`the build answered ${download.status}`)
  const bytes = new Uint8Array(await download.arrayBuffer())
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  if (bytes.length !== file.size || sha256 !== file.sha256)
    throw new Error('the build is not the one the manifest names')
  await writeFile(`${exe}.new`, bytes, { mode: 0o755 })
}

/** Stops, puts the new build in this executable's place, starts it, and exits. */
async function swap(exe: string, options: SelfUpdateOptions) {
  await options.stop()
  // A running executable can be renamed but not overwritten on Windows; elsewhere the rename
  // replaces it at once.
  if (process.platform === 'win32') await rename(exe, `${exe}.old`)
  await rename(`${exe}.new`, exe)
  if (process.platform !== 'win32') await chmod(exe, 0o755)
  options.log('[update] starting the new Companion')
  // The new one keeps the pairing and opens no browser: the editor connects again by itself.
  spawn(exe, [], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, ATORIE_COMPANION_RESTARTED: '1' }
  }).unref()
  process.exit(0)
}
