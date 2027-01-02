import { expect, test } from 'bun:test'

import { outgrowsLayersRoom } from '@open-pencil/collab'
import { SceneGraph } from '@open-pencil/scene-graph'

/** A document of `count` layers that each take about `bytes` of a room. */
function documentOf(count: number, bytes: number) {
  const graph = new SceneGraph()
  const page = graph.getPages()[0].id
  for (let index = 0; index < count; index++) {
    graph.createNode('RECTANGLE', page, { name: 'x'.repeat(bytes) })
  }
  return graph
}

test('tells a document that would fill its room from one that would not, without writing it', () => {
  // The estimate writes a few hundred layers out of however many there are.
  expect(outgrowsLayersRoom(new SceneGraph())).toBe(false)
  expect(outgrowsLayersRoom(documentOf(1200, 1000))).toBe(false)
  expect(outgrowsLayersRoom(documentOf(1200, 10_000))).toBe(true)
})
