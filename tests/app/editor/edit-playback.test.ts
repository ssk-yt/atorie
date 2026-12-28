import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, test } from 'bun:test'

import type { DocumentChange } from '@open-pencil/core'
import { draftOf, SkiaRenderer } from '@open-pencil/core/canvas'
import { getCanvasKit } from '@open-pencil/core/canvaskit'
import { SceneGraph } from '@open-pencil/scene-graph'
import { expectDefined } from '@open-pencil/test-support/assert'

import {
  afterAgentEdits,
  drawAgentDraft,
  dropAgentDraft,
  holdAgentEdit,
  playAgentEdit
} from '@/app/editor/edit-playback'
import { createEditorStore } from '@/app/editor/session/create'
import { addAgent } from '@/app/presence/registry'

let frames: (() => void)[] = []
const originals = {
  request: globalThis.requestAnimationFrame,
  cancel: globalThis.cancelAnimationFrame,
  now: performance.now
}
let time = 0

beforeEach(() => {
  frames = []
  time = 1000
  performance.now = () => time
  globalThis.requestAnimationFrame = (callback) => frames.push(() => callback(time))
  globalThis.cancelAnimationFrame = (id) => {
    frames[id - 1] = () => undefined
  }
})

afterEach(() => {
  performance.now = originals.now
  globalThis.requestAnimationFrame = originals.request
  globalThis.cancelAnimationFrame = originals.cancel
})

/** Lets `ms` pass, a frame every 16. */
function pass(ms: number) {
  for (const end = time + ms; time < end;) {
    time += 16
    for (const frame of frames.splice(0)) frame()
  }
}

async function setup() {
  const store = createEditorStore()
  const ck = await getCanvasKit()
  const renderer = new SkiaRenderer(ck, expectDefined(ck.MakeSurface(100, 100), 'surface'))
  store.setCanvasKit(ck, renderer)
  const pageId = store.state.currentPageId
  const box = store.graph.createNode('RECTANGLE', pageId, { width: 100, height: 100 })
  const agent = addAgent(store, 'mcp', undefined, {
    name: 'Designer',
    color: { r: 1, g: 0, b: 0, a: 1 },
    background: true
  })
  const move = (x: number) => {
    store.recordEdit(
      {
        label: 'Agent: move',
        onRecorded: (change: DocumentChange) => playAgentEdit(store, change, agent.id)
      },
      () => store.graph.updateNode(box.id, { x })
    )
  }
  const shown = () => renderer.feedback.played.get(box.id)?.x ?? box.x
  const cursor = () => expectDefined(store.state.presenceCursors[0], 'cursor')
  return { store, renderer, pageId, box, agent, move, shown, cursor }
}

test('an edit starts from what was shown, before any frame, and ends at the document', async () => {
  const { store, box, move, shown } = await setup()
  move(300)
  expect(box.x).toBe(300)
  expect(shown()).toBe(0)
  pass(300)
  expect(shown()).toBeGreaterThan(0)
  expect(shown()).toBeLessThan(300)
  // Another edit of the layer goes on from there, without a jump.
  const before = shown()
  move(0)
  expect(shown()).toBeCloseTo(before)
  pass(1500)
  expect(shown()).toBe(0)
  expect(store.canvasRenderers[0]?.feedback.played.size).toBe(0)
  store.dispose()
})

test("the agent's cursor goes with the edit and stays there until the agent points elsewhere", async () => {
  const { store, pageId, agent, move, shown, cursor } = await setup()
  agent.update({ status: 'thinking', cursor: { x: 0, y: 0, pageId } })
  move(300)
  // The call returns, pointing at the layer's corner, while its edit plays.
  agent.update({ status: 'editing', cursor: { x: 300, y: 0, pageId } })
  pass(500)
  expect(shown()).toBeGreaterThan(0)
  expect(cursor()).toMatchObject({ x: shown() + 50, y: 50, work: { gesture: 'move' } })
  pass(1500)
  expect(cursor()).toMatchObject({ x: 350, y: 50, work: null })
  agent.update({ status: 'editing', cursor: { x: 20, y: 30, pageId } })
  pass(400)
  expect(cursor()).toMatchObject({ x: 20, y: 30 })
  store.dispose()
})

test('an agent whose run is over stays until it has made what it did', async () => {
  const { store, agent, move } = await setup()
  let over = 0
  move(300)
  afterAgentEdits(store, agent.id, () => over++)
  pass(200)
  expect(over).toBe(0)
  pass(2000)
  expect(over).toBe(1)
  afterAgentEdits(store, agent.id, () => over++)
  expect(over).toBe(2)
  store.dispose()
})

test('a layer the person takes hold of shows as it is', async () => {
  const { store, box, move, shown } = await setup()
  move(300)
  store.graph.updateNodePreview(box.id, { x: 320 })
  pass(32)
  expect(shown()).toBe(320)
  store.dispose()
})

test('layers of an edit still being made stay out of sight, whoever else adds some', async () => {
  const { store, renderer, pageId } = await setup()
  const played = (id: string) => renderer.feedback.played.get(id)
  const end = holdAgentEdit(store)
  const frame = store.graph.createNode('FRAME', pageId, { width: 100, height: 100 })
  const child = store.graph.createNode('RECTANGLE', frame.id, { width: 10, height: 10 })
  const other = store.graph.runOutsideEdits(() => store.graph.createNode('RECTANGLE', pageId))
  expect(played(frame.id)).toEqual({ opacity: 0 })
  expect(played(child.id)).toBeUndefined()
  expect(played(other.id)).toBeUndefined()
  end()
  expect(renderer.feedback.played.size).toBe(0)
  const later = store.graph.createNode('RECTANGLE', pageId)
  expect(played(later.id)).toBeUndefined()
  store.dispose()
})

test('an edit too slow to play shows at once, and so do the next ones until the view zooms in', async () => {
  const { store, pageId, agent, move, shown } = await setup()
  const label = store.graph.createNode('TEXT', pageId, { width: 300, height: 20 })
  store.recordEdit(
    { label: 'Agent: write', onRecorded: (change) => playAgentEdit(store, change, agent.id) },
    () => store.graph.updateNode(label.id, { text: 'A sentence that takes a while to write' })
  )
  move(300)
  for (let frame = 0; frame < 20; frame++) {
    time += 80
    for (const run of frames.splice(0)) run()
  }
  expect(shown()).toBe(300)
  move(0)
  expect(shown()).toBe(0)
  store.state.zoom *= 2
  move(300)
  expect(shown()).toBe(0)
  store.dispose()
})

test('an edit over what takes long to render shows at once', async () => {
  const { store, renderer, move, shown } = await setup()
  renderer.tiledScene.redrawCost = () => 50
  move(300)
  expect(shown()).toBe(300)
  store.dispose()
})

test('an agent makes one edit after another, faster the more there is to do', async () => {
  const { store, pageId, box, agent, move, shown } = await setup()
  const others = Array.from({ length: 30 }, (_, index) =>
    store.graph.createNode('RECTANGLE', pageId, { y: index, width: 50, height: 50 })
  )
  const played = (id: string) => store.canvasRenderers[0]?.feedback.played.get(id)
  move(300)
  for (const other of others) {
    store.recordEdit(
      { label: 'Agent: move', onRecorded: (change) => playAgentEdit(store, change, agent.id) },
      () => store.graph.updateNode(other.id, { x: 200 })
    )
  }
  const ids = [box.id, ...others.map(({ id }) => id)]
  for (let frame = 0; frame < 600; frame++) {
    pass(16)
    // Only one of them is ever on its way.
    const moving = ids.filter((id) => (played(id)?.x ?? 0) > 0)
    expect(moving.length).toBeLessThan(2)
  }
  expect(shown()).toBe(box.x)
  pass(3000)
  expect(store.canvasRenderers[0]?.feedback.played.size).toBe(0)
  store.dispose()
})

test('a layer already moving goes on when another edit changes it while more are waiting', async () => {
  const { store, move, shown } = await setup()
  move(300)
  pass(400)
  const before = shown()
  move(600)
  expect(shown()).toBeCloseTo(before)
  pass(600)
  expect(shown()).toBeGreaterThan(before)
  store.dispose()
})

test('what an agent writes shows as it is written, and the edit takes it over', async () => {
  const { store, renderer, pageId, agent } = await setup()
  const staged = new SceneGraph()
  const page = expectDefined(store.graph.getNode(pageId), 'page')
  staged.nodes.set(pageId, { ...page, childIds: [] })
  const root = staged.createNode('RECTANGLE', pageId, { width: 80, height: 80 })
  const draft = draftOf(store.graph, { graph: staged, renderedIds: [root.id] }, 'call')
  expect(drawAgentDraft(store, 'call', draft, agent.id)?.at).toEqual({ x: 0, y: 0 })
  expect(renderer.feedback.leaving.map(({ layers }) => layers[0].id)).toEqual(['call/0'])
  pass(800)
  expect(renderer.feedback.played.size).toBe(0)
  expect(renderer.feedback.leaving).toHaveLength(1)
  expect(store.graph.getNode('call/0')).toBeUndefined()

  store.recordEdit(
    { label: 'Agent: render', onRecorded: (c) => playAgentEdit(store, c, agent.id, 'call') },
    () => void store.graph.createNode('RECTANGLE', pageId, { width: 80, height: 80 })
  )
  expect(renderer.feedback.leaving).toHaveLength(0)
  expect(renderer.feedback.played.size).toBe(0)
  store.dispose()
})

test('what is not made yet when the edit lands is made of its layers', async () => {
  const { store, renderer, pageId, agent } = await setup()
  const staged = new SceneGraph()
  staged.nodes.set(pageId, { ...expectDefined(store.graph.getNode(pageId), 'page'), childIds: [] })
  const first = staged.createNode('RECTANGLE', pageId, { width: 80, height: 80 })
  const second = staged.createNode('RECTANGLE', pageId, { x: 90, width: 80, height: 80 })
  const renderedIds = [first.id, second.id]
  drawAgentDraft(
    store,
    'call',
    draftOf(store.graph, { graph: staged, renderedIds }, 'call'),
    agent.id
  )
  pass(150)
  const width = renderer.feedback.played.get('call/0')?.width ?? 80
  expect(width).toBeLessThan(80)
  let made: string[] = []
  store.recordEdit(
    { label: 'Agent: render', onRecorded: (c) => playAgentEdit(store, c, agent.id, 'call') },
    () => {
      made = [0, 90].map(
        (x) => store.graph.createNode('RECTANGLE', pageId, { x, width: 80, height: 80 }).id
      )
    }
  )
  const [box = '', waiting = ''] = made
  expect(renderer.feedback.leaving).toHaveLength(0)
  expect(renderer.feedback.played.get(box)?.width).toBeCloseTo(width)
  expect(renderer.feedback.played.get(waiting)).toEqual({ opacity: 0 })
  pass(3000)
  expect(renderer.feedback.played.size).toBe(0)
  store.dispose()
})

test('a draft whose call fails goes away', async () => {
  const { store, renderer, pageId } = await setup()
  const staged = new SceneGraph()
  staged.nodes.set(pageId, { ...expectDefined(store.graph.getNode(pageId), 'page'), childIds: [] })
  const root = staged.createNode('RECTANGLE', pageId, { width: 80, height: 80 })
  const draft = draftOf(store.graph, { graph: staged, renderedIds: [root.id] }, 'call')
  drawAgentDraft(store, 'call', draft, undefined)
  dropAgentDraft(store, 'call', draft)
  expect(renderer.feedback.leaving).toHaveLength(0)
  store.dispose()
})
