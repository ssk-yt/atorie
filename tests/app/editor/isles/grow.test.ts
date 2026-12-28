import 'fake-indexeddb/auto'
import { afterEach, expect, test } from 'bun:test'

import { growIsle } from '@/app/editor/isles/grow'
import { openIsleAt } from '@/app/editor/isles/shown'
import { createEditorStore } from '@/app/editor/session/create'
import { addAgent } from '@/app/presence/registry'

const stores: ReturnType<typeof createEditorStore>[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.dispose()
})

/** Two isles side by side, the first open. */
function setup() {
  const store = createEditorStore()
  stores.push(store)
  const pageId = store.state.currentPageId
  const place = { y: 0, width: 400, height: 300 }
  const open = store.graph.createNode('SECTION', pageId, { ...place, x: 0 })
  const beside = store.graph.createNode('SECTION', pageId, { ...place, x: 500 })
  store.state.isles = true
  store.state.isleId = open.id
  return { store, pageId, open, beside }
}

test('an isle grows over a layer past its edge, in the step that drew it', () => {
  const { store, open, beside } = setup()
  const drawn = store.createShape('RECTANGLE', 380, 50, 100, 50)

  growIsle(store, open.id)
  expect(store.graph.getNode(open.id)?.width).toBe(528)
  expect(store.graph.getNode(beside.id)?.x).toBeGreaterThan(528)
  expect(store.graph.getAbsolutePosition(drawn)).toEqual({ x: 380, y: 50 })

  store.undo.undo()
  expect(store.graph.getNode(drawn)).toBeUndefined()
  expect(store.graph.getNode(open.id)?.width).toBe(400)
  expect(store.graph.getNode(beside.id)?.x).toBe(500)

  store.undo.redo()
  expect(store.graph.getNode(open.id)?.width).toBe(528)
})

test('an isle with room for its layers stays as it is', () => {
  const { store, open } = setup()
  store.createShape('RECTANGLE', 100, 100, 50, 50)
  growIsle(store, open.id)
  expect(store.graph.getNode(open.id)?.width).toBe(400)
})

test('only cursors in the open isle are drawn', () => {
  const { store, pageId } = setup()
  addAgent(store, 'chat').update({ status: 'editing', cursor: { x: 10, y: 10, pageId } })
  addAgent(store, 'chat').update({ status: 'editing', cursor: { x: 600, y: 10, pageId } })
  expect(store.state.presenceCursors).toHaveLength(1)
})

test('a point elsewhere opens the isle it is in, or the map', () => {
  const { store, open, beside } = setup()
  openIsleAt(store, { x: 10, y: 10 })
  expect(store.state.isleId).toBe(open.id)
  openIsleAt(store, { x: 600, y: 10 })
  expect(store.state.isleId).toBe(beside.id)
  openIsleAt(store, { x: 450, y: 10 })
  expect(store.state.isleId).toBeNull()
})
