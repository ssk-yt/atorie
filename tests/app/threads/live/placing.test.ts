import { afterEach, describe, expect, test } from 'bun:test'

import * as Y from 'yjs'

import type { Rect, Vector } from '@open-pencil/scene-graph/primitives'
import type { ThreadRecord } from '@open-pencil/threads/protocol'

import { createEditorStore } from '@/app/editor/session/create'
import { nearestFreeSpot } from '@/app/threads/live/free-spot'
import { placeThread } from '@/app/threads/live/placing'
import { threadsRoom } from '@/app/threads/live/room'
import { mockUI } from '@/app/threads/mock/store'

const ID = 't_0123456789abcdef'
const OTHER = 't_00000000000000bb'

function record(fields: Partial<ThreadRecord> = {}): ThreadRecord {
  return {
    id: ID,
    agent: 'a_00000001',
    agentName: 'designer',
    anchors: [],
    title: 'Screens',
    state: 'active',
    origin: { kind: 'user', by: 'sskyt' },
    cli: 'claude',
    settings: {},
    sessions: {},
    createdBy: 'sskyt',
    createdAt: '2026-12-31T00:00:00.000Z',
    updatedAt: '2026-12-31T00:00:00.000Z',
    ...fields
  }
}

const stores: ReturnType<typeof createEditorStore>[] = []

async function open() {
  const store = createEditorStore()
  stores.push(store)
  const { graph, state } = store
  const page = state.currentPageId
  const room = threadsRoom('d_0123456789abcdef', new Y.Doc(), Promise.resolve())
  await room.ready
  const place = (thread: ThreadRecord, args: object) => {
    room.putThread(thread)
    return placeThread(room, store, thread, args) as Rect & {
      parent_id: string
      thread_window: Vector
      error?: string
    }
  }
  return { graph, page, room, state, place }
}

afterEach(() => {
  mockUI.offsets.clear()
  for (const store of stores.splice(0)) store.dispose()
})

const apart = (a: Rect, b: Rect, gap: number) =>
  a.x >= b.x + b.width + gap ||
  b.x >= a.x + a.width + gap ||
  a.y >= b.y + b.height + gap ||
  b.y >= a.y + a.height + gap

describe('nearestFreeSpot', () => {
  test('keeps the wish when nothing is there, and stands just past what is', () => {
    const size = { width: 100, height: 100 }
    expect(nearestFreeSpot(size, { x: 5, y: 7 }, [], 10)).toEqual({ x: 5, y: 7 })
    const wall = { x: 0, y: -1000, width: 50, height: 2000 }
    expect(nearestFreeSpot(size, { x: 20, y: 0 }, [wall], 10)).toEqual({ x: 60, y: 0 })
  })

  test('finds a way out of a crowded page', () => {
    const size = { width: 300, height: 300 }
    const taken = Array.from({ length: 400 }, (_, i) => ({
      x: (i % 20) * 120,
      y: Math.floor(i / 20) * 120,
      width: 100,
      height: 100
    }))
    const at = nearestFreeSpot(size, { x: 1000, y: 1000 }, taken, 40)
    expect(taken.every((box) => apart({ ...at, ...size }, box, 40))).toBe(true)
  })
})

describe('place_thread', () => {
  test('new work goes beside the window, which stays when there is room', async () => {
    const { page, room, place } = await open()
    mockUI.offsets.set(ID, { dx: 1000, dy: 200 })
    const at = place(record(), { width: 390, height: 844 })
    expect(at).toMatchObject({ parent_id: page, x: 586, y: 200 })
    expect(at.thread_window).toEqual({ x: 1000, y: 200 })
    expect(room.places().get(ID)).toEqual({ dx: 1000, dy: 200, isle: null })
  })

  test('work and window keep clear of the layers there', async () => {
    const { graph, page, place } = await open()
    const box = { x: 500, y: 0, width: 600, height: 900 }
    graph.createNode('FRAME', page, box)
    mockUI.offsets.set(ID, { dx: 1000, dy: 200 })
    const at = place(record(), { width: 390, height: 844 })
    expect(apart({ ...at, width: 390 + 24 + 384 }, box, 100)).toBe(true)
    expect(at.thread_window).toEqual({ x: at.x + 390 + 24, y: at.y })
  })

  test('a thread about a layer works right of its screen, its place kept from the layer', async () => {
    const { graph, page, room, place } = await open()
    const screen = graph.createNode('FRAME', page, { x: 0, y: 0, width: 400, height: 800 })
    const button = graph.createNode('FRAME', screen.id, { x: 50, y: 300, width: 100, height: 40 })
    const at = place(record({ anchors: [button.id] }), { width: 400, height: 800 })
    expect(at).toMatchObject({ x: 500, y: 0 })
    expect(room.places().get(ID)).toEqual({ dx: 924 - 150, dy: -300 })
  })

  test('two agents at work are given different places', async () => {
    const { place } = await open()
    const size = { width: 400, height: 800 }
    const first = place(record(), size)
    const second = place(record({ id: OTHER }), size)
    expect(apart(first, second, 100)).toBe(true)
  })

  test('inside the open island, from its corner', async () => {
    const { graph, page, state, place } = await open()
    const isle = graph.createNode('SECTION', page, { x: 5000, y: 3000, width: 900, height: 900 })
    state.isles = true
    state.isleId = isle.id
    expect(place(record(), { width: 200, height: 200 })).toMatchObject({
      parent_id: isle.id,
      x: 48,
      y: 48
    })
  })

  test('inside its own island, whichever the person is in, and the window goes with it', async () => {
    const { graph, page, room, state, place } = await open()
    const size = { width: 1000, height: 1000 }
    const own = graph.createNode('SECTION', page, { x: 5000, y: 3000, ...size })
    const open_ = graph.createNode('SECTION', page, { x: 0, y: 0, ...size })
    state.isles = true
    state.isleId = open_.id
    mockUI.offsets.set(ID, {
      dx: 5600,
      dy: 3100,
      isle: { id: own.id, x: 5000, y: 3000, ...size }
    })
    expect(place(record(), { width: 200, height: 200 }).parent_id).toBe(own.id)
    expect(room.places().get(ID)?.isle?.id).toBe(own.id)
  })

  test('with a layer alone only the window moves; with neither it is refused', async () => {
    const { graph, page, place } = await open()
    const box = graph.createNode('FRAME', page, { x: 100, y: 50, width: 300, height: 300 })
    const moved = place(record(), { near_id: box.id })
    expect(moved.thread_window).toEqual({ x: 424, y: 50 })
    expect(moved.parent_id).toBeUndefined()
    expect(place(record(), {}).error).toBeDefined()
    expect(place(record(), { near_id: 'gone' }).error).toContain('gone')
  })
})
