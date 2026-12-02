import { afterEach, describe, expect, test } from 'bun:test'

import { effectScope } from 'vue'
import * as Y from 'yjs'

import { sleep } from '@open-pencil/std/timing'
import type { ThreadRecord } from '@open-pencil/threads/protocol'

import { sharePlaces } from '@/app/threads/live/places'
import { threadsRoom } from '@/app/threads/live/room'
import { mockUI } from '@/app/threads/mock/store'

const DOC = 'd_0123456789abcdef'
const RECORD: ThreadRecord = {
  id: 't_0123456789abcdef',
  agent: 'a_00000001',
  agentName: 'orchestrator',
  anchors: [],
  title: 'Logo',
  state: 'complete',
  origin: { kind: 'user', by: 'sskyt' },
  cli: 'claude',
  settings: {},
  sessions: {},
  createdBy: 'sskyt',
  createdAt: '2026-11-20T00:00:00.000Z',
  updatedAt: '2026-11-20T00:00:00.000Z'
}
const UNSENT = 't_00000000000000aa'

/** Two machines' copies of a document's threads room, kept in step as the Cloud room does. */
async function twoMachines() {
  const docs = [new Y.Doc(), new Y.Doc()] as const
  docs[0].on('update', (update: Uint8Array) => Y.applyUpdate(docs[1], update, 'remote'))
  docs[1].on('update', (update: Uint8Array) => Y.applyUpdate(docs[0], update, 'remote'))
  const here = threadsRoom(DOC, docs[0], Promise.resolve())
  const there = threadsRoom(DOC, docs[1], Promise.resolve())
  await Promise.all([here.ready, there.ready])
  return { here, there }
}

const settled = () => sleep(400)

let stop: (() => void) | null = null
afterEach(() => {
  stop?.()
  stop = null
  mockUI.offsets.clear()
})

function share(room: ReturnType<typeof threadsRoom>, inStep = () => true) {
  const scope = effectScope(true)
  scope.run(() => sharePlaces(room, inStep))
  stop = () => scope.stop()
}

describe("a thread's window keeps its place for everyone (fork)", () => {
  test('a window opens where the room says, over what this device kept', async () => {
    const { here, there } = await twoMachines()
    there.putThread(RECORD)
    there.setPlaces(new Map([[RECORD.id, { dx: 640, dy: -120 }]]))
    mockUI.offsets.set(RECORD.id, { dx: 0, dy: 0 })
    share(here)
    expect(mockUI.offsets.get(RECORD.id)).toEqual({ dx: 640, dy: -120 })
  })

  test('a window moved here is shared once it settles, and one moved there follows', async () => {
    const { here, there } = await twoMachines()
    here.putThread(RECORD)
    share(here)
    mockUI.offsets.set(RECORD.id, { dx: 300, dy: 200 })
    await settled()
    expect(there.places().get(RECORD.id)).toEqual({ dx: 300, dy: 200 })

    there.setPlaces(new Map([[RECORD.id, { dx: -50, dy: 80 }]]))
    expect(mockUI.offsets.get(RECORD.id)).toEqual({ dx: -50, dy: 80 })
  })

  test('a thread not sent yet keeps its place to this device', async () => {
    const { here, there } = await twoMachines()
    share(here)
    mockUI.offsets.set(UNSENT, { dx: 10, dy: 10 })
    await settled()
    expect(there.places().has(UNSENT)).toBe(false)
  })

  test("a first place taken out of step waits, so the room's own place is not written over", async () => {
    const { here, there } = await twoMachines()
    here.putThread(RECORD)
    const step = { in: false }
    share(here, () => step.in)
    // This device has not had the document yet: its window took the middle of its view.
    mockUI.offsets.set(RECORD.id, { dx: 1, dy: 1 })
    await settled()
    expect(there.places().has(RECORD.id)).toBe(false)

    // The room's place comes in, and is the one the window takes.
    there.setPlaces(new Map([[RECORD.id, { dx: 700, dy: 40 }]]))
    step.in = true
    await sleep(1200)
    expect(mockUI.offsets.get(RECORD.id)).toEqual({ dx: 700, dy: 40 })
    expect(there.places().get(RECORD.id)).toEqual({ dx: 700, dy: 40 })
  })

  test('a first place taken out of step is shared once in step, if the room had none', async () => {
    const { here, there } = await twoMachines()
    here.putThread(RECORD)
    const step = { in: false }
    share(here, () => step.in)
    mockUI.offsets.set(RECORD.id, { dx: 5, dy: 6 })
    await settled()
    step.in = true
    await sleep(1200)
    expect(there.places().get(RECORD.id)).toEqual({ dx: 5, dy: 6 })
  })
})
