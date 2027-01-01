import { describe, expect, test } from 'bun:test'

import { boxesOverlap, isleLinksOf, islesOf, makeRoom } from '@open-pencil/core'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import { SceneGraph, type SceneNode } from '@open-pencil/scene-graph'
import { getAxisAlignedWorldBounds } from '@open-pencil/scene-graph/coordinate'
import { computeBounds } from '@open-pencil/scene-graph/geometry'

import { editIslands, listIslands } from '#core/tools/islands'

function setup() {
  const graph = new SceneGraph()
  const figma = new FigmaAPI(graph)
  const pageId = figma.currentPageId
  const frame = (name: string, x: number, y = 0, width = 300, height = 200, parent = pageId) =>
    graph.createNode('FRAME', parent, { name, x, y, width, height })
  const edit = (...operations: Record<string, unknown>[]) =>
    editIslands.execute(figma, { operations })
  const at = (node: SceneNode) => {
    const now = graph.getNode(node.id)
    if (!now) throw new Error('Gone')
    return getAxisAlignedWorldBounds(now, graph)
  }
  const names = () => islesOf(graph, pageId).map(({ name, key }) => `${key} ${name}`)
  const links = () => {
    const name = (id: string) => graph.getNode(id)?.name
    return isleLinksOf(graph, pageId).map(({ from, to }) => `${name(from)} > ${name(to)}`)
  }
  const apart = () => {
    const boxes = islesOf(graph, pageId).map(({ bounds }) => bounds)
    return boxes.every((box, i) => boxes.slice(i + 1).every((other) => !boxesOverlap(box, other)))
  }
  const inside = (node: SceneNode) => {
    const parent = graph.getNode(graph.getNode(node.id)?.parentId ?? '')
    if (!parent) return false
    const [inner, outer] = [at(node), at(parent)]
    return (
      inner.x >= outer.x &&
      inner.y >= outer.y &&
      inner.x + inner.width <= outer.x + outer.width &&
      inner.y + inner.height <= outer.y + outer.height
    )
  }
  return { apart, at, edit, figma, frame, graph, inside, links, names, pageId }
}

describe('edit_islands', () => {
  test('sorts a page into linked islands in one call', () => {
    const { apart, edit, frame, inside, links, names } = setup()
    // The columns' layers stand between one another, so their islands cover each other at first.
    const [a, b, c, d] = [0, 400, 800, 1200].map((x) => frame(`F${x}`, x))
    edit(
      { op: 'create', name: 'Left', layer_ids: [a.id, c.id] },
      { op: 'create', name: 'Right', layer_ids: [b.id, d.id], layout: 'pack' },
      { op: 'create', name: 'Whole' },
      { op: 'link', from: 'Whole', to: 'Left', label: 'uses' },
      { op: 'link', from: 'Whole', to: '2' },
      { op: 'arrange', layout: 'tree' }
    )

    expect(names()).toEqual(['1 Left', '2 Right', '3 Whole'])
    expect(links()).toEqual(['Whole > Left', 'Whole > Right'])
    expect(apart()).toBe(true)
    expect([a, b, c, d].every(inside)).toBe(true)
  })

  test('leaves layers where they are when an island is made around them', () => {
    const { at, edit, frame, inside } = setup()
    const [a, b] = [frame('A', 100, 50), frame('B', 700, 90)]
    const before = [at(a), at(b)]
    edit({ op: 'create', name: 'Both', layer_ids: [a.id, b.id] })

    expect([at(a), at(b)]).toEqual(before)
    expect([a, b].every(inside)).toBe(true)
  })

  test('grows an island beside what it holds, and moves its neighbour aside', () => {
    const { apart, at, edit, frame, inside } = setup()
    const [a, b, late] = [frame('A', 0), frame('B', 600), frame('Late', 5000, 5000, 900)]
    edit(
      { op: 'create', name: 'One', layer_ids: [a.id] },
      { op: 'create', name: 'Two', layer_ids: [b.id] }
    )
    edit({ op: 'add', island: 'One', layer_ids: [late.id] })

    expect([a, b, late].every(inside)).toBe(true)
    expect(boxesOverlap(at(a), at(late))).toBe(false)
    expect(apart()).toBe(true)
  })

  test('exchanges keys and keeps the lines', () => {
    const { edit, links, names } = setup()
    edit(
      { op: 'create', name: 'A' },
      { op: 'create', name: 'B' },
      { op: 'create', name: 'C' },
      { op: 'link', from: 'A', to: 'B' }
    )
    edit({ op: 'set_key', island: 'A', key: '3' })

    expect(names()).toEqual(['1 C', '2 B', '3 A'])
    expect(links()).toEqual(['A > B'])
    // The other way round is the same line.
    edit({ op: 'link', from: 'B', to: 'A' })
    expect(links()).toEqual(['B > A'])
    edit({ op: 'unlink', from: 'B', to: 'A' })
    expect(links()).toEqual([])
  })

  test('removes an island and keeps its layers, unless told to delete them', () => {
    const { at, edit, frame, graph, links, names, pageId } = setup()
    const [a, b] = [frame('A', 0), frame('B', 900)]
    edit(
      { op: 'create', name: 'One', layer_ids: [a.id] },
      { op: 'create', name: 'Two', layer_ids: [b.id] },
      { op: 'link', from: 'One', to: 'Two' }
    )
    const before = at(a)
    edit({ op: 'remove', island: 'One' }, { op: 'remove', island: 'Two', delete_layers: true })

    expect(names()).toEqual([])
    expect(links()).toEqual([])
    expect(graph.getNode(a.id)?.parentId).toBe(pageId)
    expect(at(a)).toEqual(before)
    expect(graph.getNode(b.id)).toBeUndefined()
  })

  test('takes layers out below everything else, and fits what stays', () => {
    const { at, edit, frame, graph, pageId } = setup()
    const [a, b] = [frame('A', 0), frame('B', 500)]
    edit({ op: 'create', name: 'One', layer_ids: [a.id, b.id] })
    edit({ op: 'take_out', layer_ids: [b.id] }, { op: 'fit', island: 'One' })

    const [isle] = islesOf(graph, pageId)
    expect(graph.getNode(b.id)?.parentId).toBe(pageId)
    expect(isle.bounds.width).toBe(396)
    expect(at(b).y).toBeGreaterThan(isle.bounds.y + isle.bounds.height)
  })

  test('refuses what it cannot do, naming the operation', () => {
    const { edit, frame, graph, pageId } = setup()
    const a = frame('A', 0)
    const component = graph.createNode('COMPONENT', pageId, { name: 'Button' })
    const instance = graph.createNode('INSTANCE', pageId, {
      name: 'Use',
      componentId: component.id
    })
    const part = graph.createNode('RECTANGLE', instance.id, { name: 'Part' })
    edit({ op: 'create', name: 'Same' }, { op: 'create', name: 'Same' })
    const [isle] = islesOf(graph, pageId)

    expect(() =>
      edit({ op: 'rename', island: isle.id, name: 'Same' }, { op: 'fit', island: 'Gone' })
    ).toThrow('Operation 2 (fit): No island "Gone"')
    expect(() => edit({ op: 'fit', island: 'Same' })).toThrow('2 islands are named "Same"')
    expect(() => edit({ op: 'add', island: isle.id, layer_ids: [part.id] })).toThrow(
      'inside the instance "Use"'
    )
    expect(() => edit({ op: 'add', island: isle.id, layer_ids: [isle.id] })).toThrow(
      'cannot go into itself'
    )
    expect(() => edit({ op: 'create', name: 'B', layer_ids: [a.id, '9:99'] })).toThrow('not found')
  })
})

describe('list_islands', () => {
  test('names each island, its links and layers, and the layers in none', () => {
    const { edit, figma, frame } = setup()
    const [a, loose] = [frame('A', 0), frame('Loose', 2000)]
    edit(
      { op: 'create', name: 'One', layer_ids: [a.id] },
      { op: 'create', name: 'Two' },
      { op: 'link', from: 'One', to: 'Two', label: 'uses' }
    )

    expect(listIslands.execute(figma, {})).toMatchObject({
      islands: [
        { name: 'One', key: '1', links: [{ label: 'uses' }], layers: [{ id: a.id, name: 'A' }] },
        { name: 'Two', key: '2', links: [], layers: [] }
      ],
      ungrouped: [{ id: loose.id, name: 'Loose' }]
    })
  })
})

describe('makeRoom', () => {
  const box = (id: string, x: number, y = 0) => ({ id, x, y, width: 100, height: 100 })

  test('pushes along what a pushed box would then stand on, and nothing else', () => {
    const moved = makeRoom([box('a', 0), box('b', 90), box('c', 200), box('far', 900)], 'a', 20)
    expect(moved.map(({ id, x, y }) => [id, x, y])).toEqual([
      ['b', 120, 0],
      ['c', 240, 0]
    ])
  })
})

describe('arranging islands', () => {
  test('leaves room between rows for the names a far-out map still shows at full size', () => {
    const { apart, at, edit, frame, graph, pageId } = setup()
    const layers = Array.from({ length: 9 }, (_, i) => frame(`F${i}`, i * 2200, 0, 2000, 3000))
    edit(
      ...layers.map(({ id, name }) => ({ op: 'create', name, layer_ids: [id] })),
      ...layers.slice(1).map(({ name }) => ({ op: 'link', from: 'F0', to: name })),
      { op: 'arrange', layout: 'tree' }
    )
    const { width } = computeBounds(islesOf(graph, pageId).map(({ bounds }) => bounds))
    const gap = at(layers[1]).y - at(layers[0]).y - 3000

    expect(apart()).toBe(true)
    // Shown whole 900 px wide, the rows stand some 70 px apart.
    expect((gap * 900) / width).toBeGreaterThan(65)
  })
})
