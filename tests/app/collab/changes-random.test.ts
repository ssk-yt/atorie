import { describe, expect, test } from 'bun:test'

import { create as createPRNG, oneOf, real53, type PRNG } from 'lib0/prng'

import { SceneGraph, type SceneNode } from '@open-pencil/scene-graph'
import { expectDefined } from '@open-pencil/test-support/assert'

import {
  differences,
  savedFile,
  settle,
  stateOf,
  withChangeRoom,
  type ChangeTab
} from '#tests/helpers/collab/change-tabs'

/** Two pages of nested frames, a component, and instances of it. */
async function startFile(): Promise<ArrayBuffer> {
  const graph = new SceneGraph()
  const first = graph.getPages()[0].id
  const second = graph.addPage('Second').id
  const button = graph.createNode('COMPONENT', second, { name: 'Button' })
  graph.createNode('RECTANGLE', button.id, { name: 'back' })
  graph.createNode('TEXT', button.id, { name: 'label', text: 'OK' })
  for (const page of [first, second]) {
    for (let index = 0; index < 4; index++) {
      const frame = graph.createNode('FRAME', page, { name: `f${index}` })
      const inner = graph.createNode('FRAME', frame.id, { name: 'inner' })
      graph.createNode('RECTANGLE', inner.id, { name: 'r' })
      graph.createNode('RECTANGLE', frame.id, { name: 's' })
      graph.createInstance(button.id, frame.id, { name: 'ok' })
    }
  }
  return savedFile(graph)
}

const inInstance = (graph: SceneGraph, node: SceneNode) =>
  node.parentId !== null &&
  graph.closest(node.parentId, (above) => above.type === 'INSTANCE') !== undefined
/** Inside a component, where the layers others copy are. */
const inComponent = (graph: SceneGraph, node: SceneNode) =>
  graph.closest(node.id, (above) => above.type === 'COMPONENT') !== undefined

function randomEdit(random: PRNG, tab: ChangeTab) {
  const { graph, store } = tab
  const layers = [...graph.getAllNodes()].filter(
    (node) => node.parentId !== null && node.type !== 'CANVAS'
  )
  const free = layers.filter((node) => !inInstance(graph, node) && !inComponent(graph, node))
  const places = [
    ...graph.getPages().map((page) => page.id),
    ...free.filter((node) => node.type === 'FRAME').map((node) => node.id)
  ]
  const component = layers.find((node) => node.type === 'COMPONENT')
  // An instance's overrides are one value, so of two people who edit its layers out of each
  // other's sight the later one wins, as in a room that holds every layer.
  const any = oneOf(
    random,
    tab.online
      ? layers
      : layers.filter((node) => node.type !== 'INSTANCE' && !inInstance(graph, node))
  )
  const roll = real53(random)
  if (roll < 0.15 || free.length < 6) {
    graph.createNode(real53(random) < 0.5 ? 'FRAME' : 'ELLIPSE', oneOf(random, places), {
      name: 'new',
      x: Math.round(real53(random) * 100)
    })
  } else if (roll < 0.25 && component) {
    graph.createInstance(component.id, oneOf(random, places), { name: 'live' })
  } else if (roll < 0.55) {
    store.updateNode(any.id, { opacity: Math.round(real53(random) * 16) / 16 })
  } else if (roll < 0.6) {
    store.updateNode(any.id, { name: `n${Math.round(real53(random) * 100)}` })
  } else if (roll < 0.68) {
    graph.deleteNode(oneOf(random, free).id)
  } else if (roll < 0.84) {
    graph.reparentNode(oneOf(random, free).id, oneOf(random, places))
  } else if (roll < 0.95) {
    const node = oneOf(random, free)
    const parentId = expectDefined(node.parentId, 'parent')
    const count = graph.getNode(parentId)?.childIds.length ?? 1
    graph.insertChildAt(node.id, parentId, Math.floor(real53(random) * count))
  } else {
    const instance = free.find((node) => node.type === 'INSTANCE')
    if (instance) graph.detachInstance(instance.id)
  }
}

/** Every layer is where its parent says, once. */
function expectWholeTree(graph: SceneGraph) {
  const seen = new Set<string>()
  const pending = [graph.rootId]
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    expect(seen.has(id)).toBe(false)
    seen.add(id)
    for (const childId of graph.getNode(id)?.childIds ?? []) {
      expect(graph.getNode(childId)?.parentId).toBe(id)
      pending.push(childId)
    }
  }
  expect(seen.size).toBe(graph.nodes.size)
}

describe('random edits in a room of changes', () => {
  for (const seed of [3, 17, 29, 43, 61, 71, 83, 97]) {
    test(`everyone ends with one document, through saves and lost connections (seed ${seed})`, async () => {
      const random = createPRNG(seed)
      let file = await startFile()
      await withChangeRoom(async (room) => {
        const first = await room.open(file)
        first.sync.share('first')
        let tabs = [first, await room.open(file), await room.open(file)]
        for (let round = 0; round < 8; round++) {
          for (const tab of tabs) if (real53(random) < 0.5) tab.disconnect()
          for (let step = 0; step < 12; step++) {
            randomEdit(random, oneOf(random, tabs))
            await settle()
          }
          for (const tab of tabs) tab.connect()
          await settle()
          for (const tab of tabs) {
            expectWholeTree(tab.graph)
            // A tab that joined since opened another file, which fills in some things its own way.
            expect(differences(first.graph, tab.graph, { seen: round > 1 })).toEqual([])
            expect(tab.sync.missing().size).toBe(0)
          }
          if (round % 3 !== 1) continue
          // The saver stores the document, the room gives up what it stored, and a tab joins.
          const state = stateOf(first)
          file = await savedFile(first.graph)
          // Editing goes on while the file is on its way, which it does not hold.
          for (let step = 0; step < 3; step++) {
            randomEdit(random, oneOf(random, tabs))
            await settle()
          }
          if (real53(random) < 0.6) first.sync.stored(state, `round ${round}`)
          await settle()
          const late = await room.open(file)
          await settle()
          expect(differences(first.graph, late.graph, { seen: true })).toEqual([])
          expect(tabs.map((tab) => tab.behind)).toEqual([0, 0, 0])
          // It takes the place of a tab that was there, and edits with the others from here.
          tabs[2].close()
          tabs = [first, tabs[1], late]
        }
      })
    })
  }
})
