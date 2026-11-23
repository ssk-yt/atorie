import { afterEach, describe, expect, setSystemTime, test } from 'bun:test'

import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import * as Y from 'yjs'

import { TAKEOVER_AFTER_MS, UNRESPONSIVE_AFTER_MS } from '@open-pencil/threads/protocol'

import { runnerHealth, silentFor, watchPeers } from '@/app/threads/live/liveness'

/** Another machine's page in the room: its presence, carried to this page's awareness. */
function otherPage(here: Awareness, peer: string) {
  const there = new Awareness(new Y.Doc())
  const say = (companion: boolean) => {
    there.setLocalStateField('openfigma', {
      peer,
      companion: companion ? { beat: new Date().toISOString(), clis: [], running: [] } : undefined
    })
    applyAwarenessUpdate(here, encodeAwarenessUpdate(there, [there.clientID]), 'remote')
  }
  return { say }
}

let stop: (() => void) | null = null
afterEach(() => {
  stop?.()
  stop = null
  setSystemTime()
})

describe('whether a runner on another machine answers (05 §9.3)', () => {
  test('a page beating with its Companion is alive; one that stops goes quiet, then silent', () => {
    const start = new Date('2026-11-23T10:00:00Z')
    setSystemTime(start)
    const here = new Awareness(new Y.Doc())
    stop = watchPeers(here, () => undefined)
    const mika = otherPage(here, 'pb')
    mika.say(true)
    expect(runnerHealth('pb')).toBeUndefined()

    setSystemTime(new Date(start.getTime() + UNRESPONSIVE_AFTER_MS + 1))
    expect(runnerHealth('pb')).toBe('unresponsive')
    mika.say(true)
    expect(runnerHealth('pb')).toBeUndefined()

    // Its Companion stopped: the page is still there, but no longer counts as alive.
    mika.say(false)
    setSystemTime(new Date(start.getTime() + UNRESPONSIVE_AFTER_MS + TAKEOVER_AFTER_MS + 2))
    expect(runnerHealth('pb')).toBe('silent')
  })

  test('a runner never seen counts as silent from when this page joined, and none outside a room', () => {
    const start = new Date('2026-11-23T10:00:00Z')
    setSystemTime(start)
    expect(silentFor('pz')).toBe(0)
    stop = watchPeers(new Awareness(new Y.Doc()), () => undefined)
    setSystemTime(new Date(start.getTime() + 90_000))
    expect(silentFor('pz')).toBe(90_000)
    expect(runnerHealth('pz')).toBe('unresponsive')
  })
})
