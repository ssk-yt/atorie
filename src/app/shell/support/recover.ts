/**
 * Getting a web app that cannot start onto its newest version. A new version waits until the
 * running app offers it (`updater/web.ts`), so an app that fails before that would stay on the
 * failing one however often it is reloaded. Runs without the app bundle, as the notice does.
 */

/** How long a new version may take to install: it downloads the whole app. */
const INSTALL_WAIT_MS = 120_000
/** An app that fails again this soon after moving on its own waits for the person. */
const RETRY_AFTER_MS = 10 * 60_000
const TRIED_KEY = 'atorie:boot-recovery'

type Worker = EventTarget & {
  readonly state: ServiceWorkerState
  postMessage(message: unknown): void
}

type Registration = {
  readonly installing: Worker | null
  readonly waiting: Worker | null
  update(): Promise<unknown>
  unregister(): Promise<boolean>
}

export type RecoveryHost = {
  registration(): Promise<Registration | undefined>
  /** The page's own storage, or undefined where the browser refuses it. */
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined
  caches: { keys(): Promise<string[]>; delete(name: string): Promise<boolean> } | undefined
  reload(): void
  now(): number
}

function sessionStore(): Storage | undefined {
  try {
    // oxlint-disable-next-line @open-pencil/runtime/no-direct-storage-access -- Read before the app bundle, whose storage modules may be what failed.
    return globalThis.sessionStorage
  } catch {
    return undefined
  }
}

export function browserRecoveryHost(): RecoveryHost {
  return {
    registration: () =>
      'serviceWorker' in navigator
        ? navigator.serviceWorker.getRegistration()
        : Promise.resolve(undefined),
    storage: sessionStore(),
    caches: 'caches' in globalThis ? globalThis.caches : undefined,
    reload: () => globalThis.location.reload(),
    now: () => Date.now()
  }
}

/** Resolves true once the worker reaches the state, and false if it fails or takes too long. */
function reaches(worker: Worker, state: ServiceWorkerState, waitMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const settle = (reached: boolean) => {
      clearTimeout(timer)
      worker.removeEventListener('statechange', check)
      resolve(reached)
    }
    const check = () => {
      if (worker.state === state) settle(true)
      else if (worker.state === 'redundant') settle(false)
    }
    const timer = setTimeout(() => settle(false), waitMs)
    worker.addEventListener('statechange', check)
    check()
  })
}

/** Counts the move before making it; without storage to count in, nothing moves on its own. */
function mayMove(host: RecoveryHost): boolean {
  const { storage } = host
  if (!storage) return false
  try {
    const tried = Number(storage.getItem(TRIED_KEY) ?? 0)
    if (host.now() - tried < RETRY_AFTER_MS) return false
    storage.setItem(TRIED_KEY, String(host.now()))
    return true
  } catch {
    return false
  }
}

/**
 * Looks for a newer version than the one that failed and reloads into it, once. Returns whether it
 * reloads; false means the failing version is the newest there is.
 */
export async function moveToNewerVersion(
  host: RecoveryHost = browserRecoveryHost(),
  waitMs = INSTALL_WAIT_MS
): Promise<boolean> {
  try {
    const registration = await host.registration()
    if (!registration) return false
    // Offline there is nothing newer to fetch, but one may be waiting already.
    await registration.update().catch(() => undefined)
    if (registration.installing) await reaches(registration.installing, 'installed', waitMs)
    const { waiting } = registration
    if (!waiting || !mayMove(host)) return false
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- A worker takes no origin.
    waiting.postMessage({ type: 'SKIP_WAITING' })
    if (!(await reaches(waiting, 'activated', waitMs))) return false
    host.reload()
    return true
  } catch (error) {
    console.warn('[support] no newer version could be taken', error)
    return false
  }
}

/**
 * Loads the app from the server again, dropping the service worker and the app files it keeps, as
 * the person asked. Documents, threads and settings are kept elsewhere and stay.
 */
export async function loadFromServer(host: RecoveryHost = browserRecoveryHost()): Promise<void> {
  try {
    await (await host.registration())?.unregister()
    const { caches } = host
    if (caches) {
      const names = (await caches.keys()).filter((name) => name.startsWith('workbox-'))
      await Promise.all(names.map((name) => caches.delete(name)))
    }
  } catch (error) {
    console.warn('[support] the kept app files could not be dropped', error)
  }
  host.reload()
}
