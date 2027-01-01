import { afterEach, describe, expect, test } from 'bun:test'

import * as Y from 'yjs'

import type { ThreadRecord } from '@open-pencil/threads/protocol'

import { createEditorStore } from '@/app/editor/session/create'
import { islandOf, setThreadIsland } from '@/app/threads/live/islands'
import { threadsRoom } from '@/app/threads/live/room'
import { mockUI } from '@/app/threads/mock/store'

const OWN = 't_0123456789abcdef'
const OTHER = 't_00000000000000bb'

const stores: ReturnType<typeof createEditorStore>[] = []

/** A page with two isles, the first holding a layer, and a room with two threads. */
async function open() {
  const store = createEditorStore()
  stores.push(store)
  const { graph, state } = store
  const page = state.currentPageId
  const size = { width: 1000, height: 1000 }
  const chat = graph.createNode('SECTION', page, { name: 'Chat', x: 0, y: 0, ...size })
  const notes = graph.createNode('SECTION', page, { name: 'Notes', x: 3000, y: 0, ...size })
  const layer = graph.createNode('FRAME', chat.id, { x: 50, y: 50, width: 300, height: 300 })
  state.isles = true
  const room = threadsRoom('d_0123456789abcdef', new Y.Doc(), Promise.resolve())
  await room.ready
  const thread = (id: string, fields: Partial<ThreadRecord> = {}): ThreadRecord => {
    const record: ThreadRecord = {
      id,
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
      createdAt: '2027-01-01T00:00:00.000Z',
      updatedAt: '2027-01-01T00:00:00.000Z',
      ...fields
    }
    room.putThread(record)
    return record
  }
  const own = thread(OWN)
  const put = (args: object) => setThreadIsland(room, store, own, args)
  return { graph, room, store, page, chat, notes, layer, own, thread, put }
}

afterEach(() => {
  mockUI.offsets.clear()
  for (const store of stores.splice(0)) store.dispose()
})

describe('set_thread_island', () => {
  test('puts its own thread in an island, clear of the layers there', async () => {
    const { room, store, chat, own, put } = await open()
    expect(put({ island_id: chat.id })).toEqual({ threads: [OWN] })
    expect(islandOf(room, store, own)).toEqual({ id: chat.id, name: 'Chat' })
    const place = room.places().get(OWN)
    expect(place?.isle?.id).toBe(chat.id)
    expect(place?.dx).toBeGreaterThanOrEqual(350)
  })

  test('takes a thread out, its window clear of every island', async () => {
    const { room, store, chat, notes, own, put } = await open()
    put({ island_id: notes.id })
    put({ island_id: null })
    expect(islandOf(room, store, own)).toBeNull()
    const { dx = 0, dy = 0 } = room.places().get(OWN) ?? {}
    for (const { x, y, width, height } of [chat, notes]) {
      const over = dx < x + width && dx + 384 > x && dy < y + height && dy + 520 > y
      expect(over).toBe(false)
    }
  })

  test('sorts several at once, each window in a spot of its own', async () => {
    const { room, store, notes, thread, put } = await open()
    const other = thread(OTHER)
    expect(put({ island_id: notes.id, thread_ids: [OWN, OTHER, OWN] })).toEqual({
      threads: [OWN, OTHER]
    })
    expect(islandOf(room, store, other)?.id).toBe(notes.id)
    const [a, b] = [room.places().get(OWN), room.places().get(OTHER)]
    expect(
      Math.abs((a?.dx ?? 0) - (b?.dx ?? 0)) >= 384 || Math.abs((a?.dy ?? 0) - (b?.dy ?? 0)) >= 520
    ).toBe(true)
  })

  test('a thread in its island already stays where it is', async () => {
    const { room, chat, put } = await open()
    mockUI.offsets.set(OWN, { dx: 600, dy: 400 })
    put({ island_id: chat.id })
    expect(room.places().get(OWN)).toMatchObject({ dx: 600, dy: 400, isle: { id: chat.id } })
  })

  test('a thread about a layer follows the layer, and is refused with what to do', async () => {
    const { chat, notes, layer, thread, put } = await open()
    thread(OTHER, { anchors: [layer.id] })
    const refused = { id: OTHER, reason: expect.stringContaining('edit_islands') }
    expect(put({ island_id: notes.id, thread_ids: [OTHER] })).toEqual({
      threads: [],
      refused: [refused]
    })
    expect(put({ island_id: null, thread_ids: [OTHER] })).toEqual({
      threads: [],
      refused: [refused]
    })
    expect(put({ island_id: chat.id, thread_ids: [OTHER] })).toEqual({ threads: [OTHER] })
  })

  test('refuses what is no island, and names threads that are not there', async () => {
    const { chat, layer, put } = await open()
    expect(put({ island_id: layer.id })).toHaveProperty('error')
    expect(put({ island_id: 'gone' })).toHaveProperty('error')
    expect(put({ island_id: chat.id, thread_ids: [OTHER] })).toMatchObject({
      refused: [{ id: OTHER }]
    })
  })
})
