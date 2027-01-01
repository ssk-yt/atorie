import 'fake-indexeddb/auto'
import { afterEach, describe, expect, test } from 'bun:test'

import { createEditorStore } from '@/app/editor/session/create'
import {
  isleShift,
  placeAt,
  showThreadInIsle,
  threadIsle,
  visitThreadIsle
} from '@/app/threads/isles'
import { MOCK_THREADS, mockUI, type MockThread } from '@/app/threads/mock/store'

const stores: ReturnType<typeof createEditorStore>[] = []
const threads: string[] = []

afterEach(() => {
  mockUI.offsets.clear()
  mockUI.openWindows.clear()
  mockUI.reveal = null
  for (const id of threads.splice(0)) {
    const index = MOCK_THREADS.findIndex((thread) => thread.id === id)
    if (index !== -1) MOCK_THREADS.splice(index, 1)
  }
  for (const store of stores.splice(0)) store.dispose()
})

/** A page with two islands, seen from the first, and a loose layer. */
function setup() {
  const store = createEditorStore()
  stores.push(store)
  const { graph, state } = store
  const page = state.currentPageId
  const size = { width: 1000, height: 1000 }
  const first = graph.createNode('SECTION', page, { x: 0, y: 0, ...size }).id
  const second = graph.createNode('SECTION', page, { x: 3000, y: 0, ...size }).id
  const card = graph.createNode('FRAME', second, { x: 10, y: 10, width: 100, height: 100 }).id
  const loose = graph.createNode('FRAME', page, { x: 9000, y: 0, width: 100, height: 100 }).id
  state.isles = true
  state.isleId = first
  const thread = (id: string, fields: Partial<MockThread> = {}): MockThread => {
    const made: MockThread = {
      id,
      agent: { name: 'designer', color: '#000000' },
      title: id,
      state: 'complete',
      stateDetail: '',
      anchor: null,
      pageId: page,
      hop: 0,
      lines: [],
      usage: { tokens: '0', cost: '$0.00' },
      updatedAtLabel: '',
      ...fields
    }
    MOCK_THREADS.push(made)
    threads.push(id)
    return made
  }
  return { store, graph, state, first, second, card, loose, thread }
}

describe('the island a thread belongs to', () => {
  test('is that of its layer, wherever the layer goes', () => {
    const { store, graph, first, second, card, loose, thread } = setup()
    const about = thread('about', { anchorNodeId: card })
    expect(threadIsle(store, about)).toBe(second)
    graph.reparentNode(card, first)
    expect(threadIsle(store, about)).toBe(first)
    expect(threadIsle(store, thread('loose', { anchorNodeId: loose }))).toBeNull()
  })

  test('is the one its window was given, else the one the window stands in', () => {
    const { store, graph, first, second, thread } = setup()
    const given = thread('given')
    mockUI.offsets.set('given', placeAt(graph, { x: 2000, y: 0 }, second))
    expect(threadIsle(store, given)).toBe(second)
    graph.deleteNode(second)
    expect(threadIsle(store, given)).toBeNull()

    mockUI.offsets.set('inside', { dx: 500, dy: 500 })
    expect(threadIsle(store, thread('inside'))).toBe(first)
    // One put down on the map is over an island only by chance.
    mockUI.offsets.set('map', placeAt(graph, { x: 500, y: 500 }, null))
    expect(threadIsle(store, thread('map'))).toBeNull()
  })

  test('is that of the thread that started it until it has a place of its own', () => {
    const { store, second, card, thread } = setup()
    thread('parent', { anchorNodeId: card })
    const child = thread('child', { parent: 'parent' })
    expect(threadIsle(store, child)).toBe(second)
    mockUI.offsets.set('child', { dx: 2000, dy: 0 })
    expect(threadIsle(store, child)).toBeNull()
  })
})

test('a window goes with its island when that moves, and stays when it only grows', () => {
  const { graph, second } = setup()
  const place = placeAt(graph, { x: 3100, y: 50 }, second)
  graph.updateNode(second, { x: 2800, width: 1200 })
  expect(isleShift(graph, place)).toEqual({ x: 0, y: 0 })
  graph.updateNode(second, { x: 3800, y: -500 })
  expect(isleShift(graph, place)).toEqual({ x: 800, y: -500 })
})

describe('showing a thread', () => {
  test('opens its island, or the map when it belongs to none', async () => {
    const { store, state, second, card, thread } = setup()
    await visitThreadIsle(store, thread('about', { anchorNodeId: card }))
    expect(state.isleId).toBe(second)

    mockUI.offsets.set('nowhere', { dx: 2000, dy: 0 })
    await showThreadInIsle(store, thread('nowhere'))
    expect(state.isleId).toBeNull()
    expect(mockUI.openWindows.has('nowhere')).toBe(true)
    expect(mockUI.reveal).toBe('nowhere')
  })

  test('leaves the view alone in its own island, and while islands are off', async () => {
    const { store, state, first, card, thread } = setup()
    mockUI.offsets.set('here', { dx: 500, dy: 500 })
    await visitThreadIsle(store, thread('here'))
    expect(state.isleId).toBe(first)
    // It only stood there; from now on it goes where the island goes.
    expect(mockUI.offsets.get('here')?.isle?.id).toBe(first)

    state.isles = false
    await visitThreadIsle(store, thread('about', { anchorNodeId: card }))
    expect(state.isleId).toBe(first)
  })
})
