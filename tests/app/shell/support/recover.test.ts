import { describe, expect, test } from 'bun:test'

import { loadFromServer, moveToNewerVersion, type RecoveryHost } from '@/app/shell/support/recover'

class FakeWorker extends EventTarget {
  messages: unknown[] = []
  constructor(public state: ServiceWorkerState) {
    super()
  }
  become(state: ServiceWorkerState) {
    this.state = state
    this.dispatchEvent(new Event('statechange'))
  }
  postMessage(message: unknown) {
    this.messages.push(message)
    queueMicrotask(() => this.become('activated'))
  }
}

function browser(workers: { installing?: FakeWorker; waiting?: FakeWorker; offline?: boolean }) {
  const registration = {
    installing: null as FakeWorker | null,
    waiting: workers.waiting ?? null,
    unregistered: 0,
    async update() {
      if (workers.offline) throw new TypeError('offline')
      const { installing } = workers
      if (!installing) return
      registration.installing = installing
      setTimeout(() => {
        registration.installing = null
        registration.waiting = installing
        installing.become('installed')
      }, 1)
    },
    async unregister() {
      registration.unregistered++
      return true
    }
  }
  const kept = new Map<string, string>()
  const caches = new Set(['workbox-precache-v2-https://atorie.test/', 'shiki'])
  const state = { reloads: 0, now: 10_000_000 }
  const host: RecoveryHost = {
    registration: async () => registration,
    storage: {
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => void kept.set(key, value)
    },
    caches: { keys: async () => [...caches], delete: async (name) => caches.delete(name) },
    reload: () => void state.reloads++,
    now: () => state.now
  }
  return { host, registration, caches, state }
}

describe('an app that cannot start', () => {
  test('takes the version already waiting, which only a running app offers', async () => {
    const waiting = new FakeWorker('installed')
    const { host, state } = browser({ waiting, offline: true })
    expect(await moveToNewerVersion(host)).toBe(true)
    expect(waiting.messages).toEqual([{ type: 'SKIP_WAITING' }])
    expect(state.reloads).toBe(1)
  })

  test('waits for a version the server just published to install', async () => {
    const { host, state } = browser({ installing: new FakeWorker('installing') })
    expect(await moveToNewerVersion(host)).toBe(true)
    expect(state.reloads).toBe(1)
  })

  test('stays on the notice when the failing version is the newest', async () => {
    const { host, state } = browser({})
    expect(await moveToNewerVersion(host)).toBe(false)
    expect(state.reloads).toBe(0)
  })

  test('does not reload over and over', async () => {
    const page = browser({ waiting: new FakeWorker('installed') })
    await moveToNewerVersion(page.host)
    page.registration.waiting = new FakeWorker('installed')
    expect(await moveToNewerVersion(page.host)).toBe(false)
    expect(page.state.reloads).toBe(1)
    page.state.now += 11 * 60_000
    expect(await moveToNewerVersion(page.host)).toBe(true)
  })

  test('gives up on a version that does not install in time', async () => {
    const { host, registration, state } = browser({ offline: true })
    registration.installing = new FakeWorker('installing')
    expect(await moveToNewerVersion(host, 5)).toBe(false)
    expect(state.reloads).toBe(0)
  })

  test('loads from the server when asked, dropping only the app files', async () => {
    const { host, registration, caches, state } = browser({})
    await loadFromServer(host)
    expect(registration.unregistered).toBe(1)
    expect([...caches]).toEqual(['shiki'])
    expect(state.reloads).toBe(1)
  })
})
