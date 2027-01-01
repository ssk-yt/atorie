import { describe, expect, test } from 'bun:test'

import {
  createEditor,
  isleLinksOf,
  isleOf,
  islesOf,
  isleTyped,
  setIsleLinks,
  shownRoot
} from '@open-pencil/core'
import type { SceneNode } from '@open-pencil/scene-graph'

function setup() {
  const editor = createEditor({ getViewportSize: () => ({ width: 800, height: 600 }) })
  const { graph, state } = editor
  const pageId = state.currentPageId
  const isle = (name: string, x: number, data: Record<string, string> = {}): SceneNode =>
    graph.createNode('SECTION', pageId, {
      name,
      x,
      y: 100,
      width: 400,
      height: 300,
      pluginData: Object.entries(data).map(([key, value]) => ({ pluginId: '', key, value }))
    })
  return { editor, graph, state, pageId, isle }
}

describe('isles', () => {
  test('are the top-level sections, in the order of the keys they have or are given', () => {
    const { graph, pageId, isle } = setup()
    const whole = isle('Whole', 0, { 'isle.key': '2', 'isle.links': '1\topens\n9\tnowhere' })
    const part = isle('Part', 1000)
    const last = isle('Last', 2000)
    graph.createNode('SECTION', part.id, { name: 'Inner' })
    graph.createNode('FRAME', pageId, { name: 'Loose' })

    expect(islesOf(graph, pageId).map(({ id, key }) => [id, key])).toEqual([
      [part.id, '1'],
      [whole.id, '2'],
      [last.id, '3']
    ])
    expect(isleLinksOf(graph, pageId)).toEqual([{ from: whole.id, to: part.id, label: 'opens' }])
  })

  test('are numbered past ten, each reached by its digits', () => {
    const { graph, pageId, isle } = setup()
    // The tenth's key was once kept as 0.
    const made = Array.from({ length: 23 }, (_, i) => isle(`I${i + 1}`, i * 500))
    const tenth = isle('Tenth', 20_000, { 'isle.key': '0', 'isle.links': '0\tself' })
    const isles = islesOf(graph, pageId)
    expect(isles.map(({ key }) => key)).toEqual(Array.from({ length: 24 }, (_, i) => `${i + 1}`))
    expect(isles[9].id).toBe(tenth.id)

    const typed = (digits: string) => isleTyped(isles, digits)?.key
    expect(['1', '12', '24', '0', '10', '39'].map(typed)).toEqual([
      '1',
      '12',
      '24',
      '10',
      '10',
      '9'
    ])
    expect(isleTyped(isles.slice(0, 5), '12')?.key).toBe('2')

    const last = made[22].id
    setIsleLinks(graph, pageId, [{ from: made[0].id, to: last, label: '' }])
    expect(isleLinksOf(graph, pageId)).toEqual([{ from: made[0].id, to: last, label: '' }])
  })

  test('hold their layers at any depth, and no loose one', () => {
    const { graph, pageId, isle } = setup()
    const part = isle('Part', 0)
    const frame = graph.createNode('FRAME', part.id)
    const deep = graph.createNode('RECTANGLE', frame.id)
    const loose = graph.createNode('FRAME', pageId)

    expect([part, deep, loose].map((node) => isleOf(graph, pageId, node.id))).toEqual([
      part.id,
      part.id,
      null
    ])
  })

  test('are ignored wherever they are off', () => {
    const { editor, state, pageId, isle } = setup()
    state.isleId = isle('Part', 1000).id

    expect(shownRoot(state)).toBe(pageId)
    expect(editor.graph.getNode(editor.createShape('RECTANGLE', 5, 6, 10, 10))).toMatchObject({
      parentId: pageId,
      x: 5,
      y: 6
    })
  })

  test('take a new layer where it was put on the canvas', () => {
    const { editor, state, graph, isle } = setup()
    const part = isle('Part', 1000)
    state.isles = true
    state.isleId = part.id

    const id = editor.createShape('RECTANGLE', 1050, 140, 10, 10)

    expect(graph.getNode(id)?.parentId).toBe(part.id)
    expect(graph.getAbsolutePosition(id)).toEqual({ x: 1050, y: 140 })
  })

  test('limit Select all to the open one', () => {
    const { editor, state, graph, isle } = setup()
    const part = isle('Part', 0)
    isle('Other', 1000)
    const inside = graph.createNode('RECTANGLE', part.id)
    state.isles = true
    state.isleId = part.id

    editor.selectAll()

    expect([...state.selectedIds]).toEqual([inside.id])
  })

  test('never swallow one another when moved over', () => {
    const { editor, state, graph, pageId, isle } = setup()
    const big = isle('Big', 0)
    const small = isle('Small', 100)
    graph.updateNode(small.id, { y: 150, width: 50, height: 50 })
    const loose = graph.createNode('FRAME', pageId, { x: 10, y: 110, width: 20, height: 20 })
    state.isles = true

    editor.adoptCoveredLayers(big.id)

    expect(graph.getNode(small.id)?.parentId).toBe(pageId)
    expect(graph.getNode(loose.id)?.parentId).toBe(big.id)
  })
})
