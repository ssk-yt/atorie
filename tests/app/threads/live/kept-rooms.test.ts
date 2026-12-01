import { afterEach, describe, expect, setSystemTime, test } from 'bun:test'

import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import * as Y from 'yjs'

import type { CollabAction } from '@/app/collab/transport/types'
import { silentFor, watchPeers } from '@/app/threads/live/liveness'
import { live } from '@/app/threads/live/state'
import {
  decodeThreadStream,
  joinThreadStream,
  publishThreadStream,
  type ThreadStreamEvent
} from '@/app/threads/live/stream'

/*
 * A page stays in the threads room of each Cloud document a tab of it has, not only the one in
 * front (fork, docs/07 §9.1): what one document's agents stream goes to its own room, and who
 * is alive is told apart per room.
 */

/** A threads room's stream as a page joins it: what the page sent there. */
function roomStream() {
  const sent: ThreadStreamEvent[] = []
  const action: CollabAction = [
    (data) => {
      const event = decodeThreadStream(data)
      if (event) sent.push(event)
    },
    () => undefined
  ]
  return { action, sent }
}

/** Another machine's page saying in a room that its Companion is alive. */
function beat(room: Awareness, peer: string) {
  const there = new Awareness(new Y.Doc())
  there.setLocalStateField('atorie', {
    peer,
    companion: { beat: new Date().toISOString(), clis: [], running: [] }
  })
  applyAwarenessUpdate(room, encodeAwarenessUpdate(there, [there.clientID]), 'remote')
}

const stops: (() => void)[] = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  live.documentId = null
  setSystemTime()
})

describe('a page in the threads rooms of several documents', () => {
  test('a run streams to its own document’s room, the one in front or not', () => {
    const front = roomStream()
    const behind = roomStream()
    stops.push(joinThreadStream('d_front', front.action, () => undefined))
    stops.push(joinThreadStream('d_behind', behind.action, () => undefined))
    live.documentId = 'd_front'

    publishThreadStream('d_behind', {
      type: 'run',
      threadId: 't_0000000000000001',
      runId: 'r_00000001'
    })

    expect(behind.sent.map((event) => event.type)).toEqual(['run'])
    expect(front.sent).toEqual([])
  })

  test('who is alive is told apart per room', () => {
    const start = new Date('2026-11-23T10:00:00Z')
    setSystemTime(start)
    const behind = new Awareness(new Y.Doc())
    stops.push(watchPeers(behind, () => undefined, 'd_behind'))
    stops.push(watchPeers(new Awareness(new Y.Doc()), () => undefined, 'd_front'))

    setSystemTime(new Date(start.getTime() + 30_000))
    // The machine runs a thread of the document behind, and says so in that room only.
    beat(behind, 'pb')
    expect(silentFor('pb', 'd_behind')).toBe(0)
    expect(silentFor('pb', 'd_front')).toBe(30_000)
    expect(silentFor('pb', 'd_none')).toBe(0)
  })
})
