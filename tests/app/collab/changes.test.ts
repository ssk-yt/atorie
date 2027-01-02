import { expect, test } from 'bun:test'

import { SceneGraph } from '@open-pencil/scene-graph'
import { expectDefined, getNodeOrThrow } from '@open-pencil/test-support/assert'

import {
  differences,
  savedFile,
  settle,
  stateOf,
  withChangeRoom,
  type ChangeTab
} from '#tests/helpers/collab/change-tabs'

/** Two frames with layers, a component of two layers, and two instances of it. */
async function sampleFile(): Promise<ArrayBuffer> {
  const graph = new SceneGraph()
  const page = graph.getPages()[0].id
  const left = graph.createNode('FRAME', page, { name: 'left', width: 400, height: 400 })
  for (const name of ['a', 'b', 'c', 'd']) {
    graph.createNode('RECTANGLE', left.id, { name, width: 10, height: 10 })
  }
  const right = graph.createNode('FRAME', page, { name: 'right', x: 500, width: 400, height: 400 })
  graph.createNode('TEXT', right.id, { name: 'title', text: 'Hello' })
  const button = graph.createNode('COMPONENT', page, { name: 'Button', y: 600 })
  graph.createNode('RECTANGLE', button.id, { name: 'back', width: 80, height: 20 })
  graph.createNode('TEXT', button.id, { name: 'label', text: 'OK' })
  graph.createInstance(button.id, right.id, { name: 'first' })
  graph.createInstance(button.id, right.id, { name: 'second' })
  return savedFile(graph)
}

const named = (graph: SceneGraph, name: string, under?: string) =>
  expectDefined(
    [...graph.getAllNodes()].find(
      (node) => node.name === name && (under === undefined || graph.isDescendant(node.id, under))
    ),
    name
  )
const childNames = (graph: SceneGraph, name: string) =>
  graph.getChildren(named(graph, name).id).map((node) => node.name)

/** Every tab shows the same document. `later` ones opened a file the room was saved as since. */
function expectSame(tabs: ChangeTab[], later: ChangeTab[] = []) {
  const [first, ...others] = tabs
  for (const other of others) expect(differences(first.graph, other.graph)).toEqual([])
  for (const other of later)
    expect(differences(first.graph, other.graph, { seen: true })).toEqual([])
}

/** Two tabs of the sample file, in a room the first one started. */
async function withTwo(
  run: (tabs: {
    a: ChangeTab
    b: ChangeTab
    file: ArrayBuffer
    room: Parameters<Parameters<typeof withChangeRoom>[0]>[0]
  }) => Promise<void>
) {
  const file = await sampleFile()
  await withChangeRoom(async (room) => {
    const a = await room.open(file)
    a.sync.share('first')
    const b = await room.open(file)
    await settle()
    await run({ a, b, file, room })
  })
}

test('a room holds only what changed, however many layers the document has', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0].id
  for (let index = 0; index < 400; index++) {
    const frame = graph.createNode('FRAME', page, { name: `frame ${index}` })
    for (let child = 0; child < 4; child++) graph.createNode('RECTANGLE', frame.id, { name: 'r' })
  }
  const file = await savedFile(graph)
  await withChangeRoom(async (room) => {
    const a = await room.open(file)
    a.sync.share('first')
    const b = await room.open(file)
    await settle()
    expect(room.bytes()).toBeLessThan(500)
    a.graph.updateNode(named(a.graph, 'frame 7').id, { opacity: 0.5 })
    await settle()
    expect(named(b.graph, 'frame 7').opacity).toBe(0.5)
    expect(room.bytes()).toBeLessThan(1000)
    expectSame([a, b])
  })
})

test('two people changing one untouched layer at once both keep their change', async () => {
  await withTwo(async ({ a, b }) => {
    a.disconnect()
    b.disconnect()
    a.graph.updateNode(named(a.graph, 'a').id, { opacity: 0.3 })
    b.graph.updateNode(named(b.graph, 'a').id, { x: 77 })
    await settle()
    a.connect()
    b.connect()
    await settle()
    for (const tab of [a, b]) {
      expect(named(tab.graph, 'a')).toMatchObject({ opacity: 0.3, x: 77 })
      expect(named(tab.graph, 'a').source.editedFields).toEqual(
        expect.arrayContaining(['opacity', 'x'])
      )
    }
    expectSame([a, b])
  })
})

test('layers made, moved, reordered and deleted reach everyone, later tabs too', async () => {
  await withTwo(async ({ a, b, file, room }) => {
    const { graph } = a
    graph.createNode('ELLIPSE', named(graph, 'left').id, { name: 'new' })
    graph.reparentNode(named(graph, 'b').id, named(graph, 'right').id)
    graph.insertChildAt(named(graph, 'd').id, named(graph, 'left').id, 0)
    graph.deleteNode(named(graph, 'c').id)
    await settle()
    expect(childNames(b.graph, 'left')).toEqual(['d', 'a', 'new'])
    expect(childNames(b.graph, 'right')).toEqual(['title', 'first', 'second', 'b'])
    // Opened from the file as it was, and from one saved since.
    const c = await room.open(file)
    const d = await room.open(await savedFile(a.graph))
    await settle()
    expectSame([a, b, c], [d])
  })
})

test('a layer someone deleted stays deleted when another changed it meanwhile', async () => {
  await withTwo(async ({ a, b, file, room }) => {
    a.disconnect()
    a.graph.deleteNode(named(a.graph, 'left').id)
    b.graph.updateNode(named(b.graph, 'a').id, { opacity: 0.2 })
    await settle()
    a.connect()
    await settle()
    const c = await room.open(file)
    await settle()
    for (const tab of [a, b, c]) {
      expect([...tab.graph.getAllNodes()].map((node) => node.name)).not.toContain('left')
      expect([...tab.graph.getAllNodes()].map((node) => node.name)).not.toContain('a')
    }
    expectSame([a, b, c])
  })
})

test('undoing a deletion brings the layers back for everyone', async () => {
  await withTwo(async ({ a, b, file, room }) => {
    const before = await room.open(file, { connected: false })
    a.store.select([named(a.graph, 'left').id])
    a.store.deleteSelected()
    await settle()
    expect([...b.graph.getAllNodes()].some((node) => node.name === 'left')).toBe(false)
    a.store.undoAction()
    await settle()
    expect(differences(before.graph, b.graph)).toEqual([])
    const c = await room.open(file)
    await settle()
    expectSame([a, b, c])
  })
})

test('what was drawn before the room arrived joins it, and wins over nothing else', async () => {
  const file = await sampleFile()
  await withChangeRoom(async (room) => {
    const a = await room.open(file)
    a.sync.share('first')
    a.graph.updateNode(named(a.graph, 'a').id, { opacity: 0.4 })
    a.graph.reparentNode(named(a.graph, 'c').id, named(a.graph, 'right').id)
    await settle()
    const b = await room.open(file, { connected: false })
    b.graph.updateNode(named(b.graph, 'b').id, { opacity: 0.6 })
    b.graph.updateNode(named(b.graph, 'a').id, { x: 5 })
    b.graph.createNode('RECTANGLE', named(b.graph, 'left').id, { name: 'early' })
    b.graph.deleteNode(named(b.graph, 'd').id)
    await settle()
    b.connect()
    await settle()
    expectSame([a, b])
    expect(named(a.graph, 'a')).toMatchObject({ opacity: 0.4, x: 5 })
    expect(named(a.graph, 'b').opacity).toBe(0.6)
    expect(childNames(a.graph, 'left')).toEqual(['a', 'b', 'early'])
  })
})

test('an edit inside an instance reaches the same layer in another tab', async () => {
  await withTwo(async ({ a, b, file, room }) => {
    const label = named(a.graph, 'label', named(a.graph, 'second').id)
    a.store.updateNode(label.id, { text: 'Cancel' })
    await settle()
    const c = await room.open(file)
    const d = await room.open(await savedFile(a.graph))
    await settle()
    for (const tab of [a, b, c, d]) {
      expect(named(tab.graph, 'label', named(tab.graph, 'second').id).text).toBe('Cancel')
      expect(named(tab.graph, 'label', named(tab.graph, 'first').id).text).toBe('OK')
    }
    expectSame([a, b, c])
  })
})

test('instances made or taken apart while the room is live come out once in the next file', async () => {
  await withTwo(async ({ a, b, room }) => {
    const button = named(a.graph, 'Button')
    a.graph.createInstance(button.id, named(a.graph, 'left').id, { name: 'third' })
    a.graph.detachInstance(named(a.graph, 'first').id)
    await settle()
    b.graph.updateNode(named(b.graph, 'label', named(b.graph, 'third').id).id, { text: 'Third' })
    // A group of untouched layers dragged into what was an instance.
    b.graph.reparentNode(named(b.graph, 'left').id, named(b.graph, 'first').id)
    await settle()
    const c = await room.open(await savedFile(b.graph))
    await settle()
    expectSame([a, b], [c])
    expect(named(c.graph, 'label', named(c.graph, 'third').id).text).toBe('Third')
    expect(childNames(c.graph, 'left')).toEqual(['a', 'b', 'c', 'd', 'third'])
  })
})

test('a component gaining a layer gives it to its instances once, in every tab', async () => {
  await withTwo(async ({ a, b, file, room }) => {
    const button = named(a.graph, 'Button')
    a.graph.createNode('ELLIPSE', button.id, { name: 'dot' })
    a.graph.syncInstances(button.id)
    await settle()
    const c = await room.open(file)
    const d = await room.open(await savedFile(a.graph))
    await settle()
    expectSame([a, b, c], [d])
    for (const tab of [a, b, c, d]) {
      expect([...tab.graph.getAllNodes()].filter((node) => node.name === 'dot')).toHaveLength(3)
    }
  })
})

test('a room gives up what its file holds, and later tabs and edits still agree', async () => {
  await withTwo(async ({ a, b, room }) => {
    const { graph } = a
    for (let index = 0; index < 60; index++) {
      graph.createNode('RECTANGLE', named(graph, 'left').id, {
        name: `n${index}`,
        x: index,
        fills: [
          {
            type: 'SOLID',
            color: { r: 0, g: 0, b: 0, a: 1 },
            opacity: 1,
            visible: true,
            blendMode: 'NORMAL'
          }
        ],
        cornerRadius: 4,
        width: 120,
        height: 40
      })
    }
    graph.createInstance(named(graph, 'Button').id, named(graph, 'left').id, { name: 'third' })
    graph.deleteNode(named(graph, 'c').id)
    graph.insertChildAt(named(graph, 'd').id, named(graph, 'left').id, 0)
    await settle()
    const before = room.bytes()
    const state = stateOf(a)
    const file = await savedFile(graph)
    a.sync.stored(state, 'second')
    await settle()
    expect(room.bytes()).toBeLessThan(before * 0.7)
    expect(b.behind).toBe(0)
    expectSame([a, b])
    const c = await room.open(file)
    await settle()
    expectSame([a, b], [c])
    c.graph.insertChildAt(named(c.graph, 'n30').id, named(c.graph, 'left').id, 2)
    await settle()
    a.graph.createNode('RECTANGLE', named(a.graph, 'left').id, { name: 'after' })
    b.graph.updateNode(named(b.graph, 'label', named(b.graph, 'third').id).id, { text: 'Late' })
    b.graph.updateNode(named(b.graph, 'n30').id, { opacity: 0.1 })
    await settle()
    expectSame([a, b], [c])
    expect(childNames(c.graph, 'left').slice(0, 4)).toEqual(['d', 'a', 'n30', 'b'])
  })
})

test('a tab that was away when the room gave up edits is told to open the file again', async () => {
  await withTwo(async ({ a, b }) => {
    b.disconnect()
    a.graph.updateNode(named(a.graph, 'a').id, { opacity: 0.4 })
    b.graph.updateNode(named(b.graph, 'b').id, { opacity: 0.7 })
    await settle()
    a.sync.stored(stateOf(a), 'second')
    b.connect()
    await settle()
    expect(b.behind).toBe(1)
    // Its own edit still reached the room first.
    expect(getNodeOrThrow(a.graph, named(a.graph, 'b').id).opacity).toBe(0.7)
  })
})

test('a layer moved out of a deleted one stays, for who opens the file from before', async () => {
  await withTwo(async ({ a, b, room, file }) => {
    const { graph } = a
    graph.reparentNode(named(graph, 'a').id, named(graph, 'right').id)
    graph.deleteNode(named(graph, 'left').id)
    await settle()
    const late = await room.open(file)
    await settle()
    expect(childNames(late.graph, 'right')).toContain('a')
    expectSame([a, b, late])
  })
})
