import { describe, expect, test } from 'bun:test'

import { runTool, setupToolTest } from '#core-tests/helpers/tools'

import { createEditor } from '@open-pencil/core'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import type { SceneGraph } from '@open-pencil/scene-graph'
import { parseColor } from '@open-pencil/scene-graph/color'
import { readGeoConstruction } from '@open-pencil/scene-graph/geo-logo'

/** The ID a creation answered with, or the test fails with what it answered instead. */
function madeId(result: unknown): string {
  if (result && typeof result === 'object' && 'id' in result && typeof result.id === 'string')
    return result.id
  throw new Error(`Not made: ${JSON.stringify(result)}`)
}

const childrenOf = (graph: SceneGraph, id: string) => graph.getChildren(id)
const named = (graph: SceneGraph, id: string, name: string) =>
  childrenOf(graph, id).find((child) => child.name === name)

// The letter a of the prototype's aria-c1: a bowl with its counter cut out, a stem, a tail.
const ARIA = `
circle bo 44,49 28
offset bi bo -12
line sl 60,0 60,1
line sr 72,0 72,1
line top 0,22 1,22
line base 0,76 1,76
point s1 sl top
point s2 sr top
point s3 sr base
point s4 sl base
shape bowl --circle bo
shape counter --circle bi --op cut
shape stem --path "s1 top s2 sr s3 base s4 sl"
`

async function logo() {
  const { graph, figma } = setupToolTest()
  const id = madeId(await runTool(figma, 'geo_new', { name: 'aria', x: 10, y: 20, size: 200 }))
  return { graph, figma, id }
}

describe('geometric logo tools (docs/03 §1.6)', () => {
  test('geo_new makes a frame over the field that keeps an empty construction', async () => {
    const { graph, figma } = setupToolTest()
    const made = await runTool(figma, 'geo_new', {
      name: 'wide',
      x: 0,
      y: 0,
      size: 300,
      field: [0, 0, 150, 50],
      unit: 2
    })
    const frame = graph.getNode(madeId(made))
    expect(made).toMatchObject({ field: [0, 0, 150, 50], unit: 2, scale: 2 })
    expect(frame && [frame.width, frame.height]).toEqual([300, 100])
    expect(frame && readGeoConstruction(frame)).toEqual({
      version: 1,
      field: [0, 0, 150, 50],
      unit: 2,
      guides: {},
      points: {},
      shapes: []
    })
    expect(frame && childrenOf(graph, frame.id).map((child) => child.name)).toEqual([
      'Construction'
    ])
  })

  test('geo_apply keeps the construction and draws the mark and its guides from it', async () => {
    const { graph, figma, id } = await logo()
    const result = await runTool(figma, 'geo_apply', { frame_id: id, commands: ARIA })
    expect(result).toMatchObject({ problems: [], counts: { shapes: 3, arcs: 4, lines: 4 } })
    const frame = graph.getNode(id)
    expect(frame && Object.keys(readGeoConstruction(frame)?.guides ?? {})).toHaveLength(6)
    expect(childrenOf(graph, id).map((child) => child.name)).toEqual(['Mark', 'Construction'])
    // add bowl, cut counter, add stem: (bowl − counter) ∪ stem.
    const mark = named(graph, id, 'Mark')
    expect(mark?.type).toBe('BOOLEAN_OPERATION')
    expect(mark?.booleanOperation).toBe('UNION')
    const [inner, stem] = mark ? childrenOf(graph, mark.id) : []
    expect([inner?.booleanOperation, stem?.name]).toEqual(['SUBTRACT', 'add stem'])
    expect(inner && childrenOf(graph, inner.id).map((child) => child.name)).toEqual([
      'add bowl',
      'cut counter'
    ])
    // The field's 100 units are the frame's 200 px; the bowl's circle is 56 units across.
    const guides = named(graph, id, 'Construction')
    const bowl =
      guides && childrenOf(graph, guides.id).find((child) => child.name.startsWith('bo:'))
    expect(bowl && [bowl.type, bowl.x, bowl.y, bowl.width, bowl.name]).toEqual([
      'ELLIPSE',
      32,
      42,
      112,
      'bo: circle r=28 @ (44,49)'
    ])
    expect(guides && childrenOf(graph, guides.id)).toHaveLength(6)
  })

  test('a failing line leaves the construction and the canvas as they were', async () => {
    const { graph, figma, id } = await logo()
    await runTool(figma, 'geo_apply', { frame_id: id, commands: ARIA })
    const before = graph.getNode(id)?.pluginData
    const mark = named(graph, id, 'Mark')?.id
    const result = await runTool(figma, 'geo_apply', {
      frame_id: id,
      commands: 'circle extra 10,10 4\nshape blob --circle missing'
    })
    expect(result).toEqual({
      error: 'line 2: no guide named missing',
      line: 2,
      command: 'shape blob --circle missing',
      changed: false
    })
    expect(graph.getNode(id)?.pluginData).toEqual(before)
    expect(named(graph, id, 'Mark')?.id).toBe(mark)
  })

  test('drawing again keeps the paint someone gave the mark and hidden guides hidden', async () => {
    const { graph, figma, id } = await logo()
    await runTool(figma, 'geo_apply', {
      frame_id: id,
      commands: 'circle c 50,50 20\nshape d --circle c'
    })
    const red = [
      { type: 'SOLID' as const, color: parseColor('#FF0000'), opacity: 1, visible: true }
    ]
    const mark = named(graph, id, 'Mark')
    const guides = named(graph, id, 'Construction')
    if (!mark || !guides) throw new Error('drawn')
    expect(mark.type).toBe('VECTOR')
    graph.updateNode(mark.id, { fills: red })
    graph.updateNode(guides.id, { visible: false })
    await runTool(figma, 'geo_apply', { frame_id: id, commands: 'set c r=30' })
    const redrawn = named(graph, id, 'Mark')
    expect(redrawn?.fills).toEqual(red)
    expect(redrawn?.width).toBeCloseTo(120, 6)
    expect(named(graph, id, 'Construction')?.visible).toBe(false)
  })

  test('geo_query and geo_svg read without changing the document', async () => {
    const { figma, id } = await logo()
    await runTool(figma, 'geo_apply', { frame_id: id, commands: ARIA })
    const shown = await runTool(figma, 'geo_query', { frame_id: id, query: 'show' })
    expect(JSON.stringify(shown)).toContain('circle bi: centre 44,49 r=16  [offset -12 from bo]')
    const exported = await runTool(figma, 'geo_svg', { frame_id: id, view: 'field' })
    const svg =
      exported && typeof exported === 'object' && 'svg' in exported ? String(exported.svg) : ''
    expect(svg).toStartWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">')
    expect(svg).toContain('<mask')
    expect(svg).toContain('M72 49A28 28 0 0 0 16 49A28 28 0 0 0 72 49Z')
    expect(svg).not.toContain('C')
  })

  test('one geo_apply is one step to undo and redo, construction and drawing together', async () => {
    const editor = createEditor()
    const figma = new FigmaAPI(editor.graph)
    const graph = editor.graph
    // As the tool runners record a document tool's call.
    const recorded = (label: string, args: Record<string, unknown>) =>
      editor.recordEditAsync({ label }, () => runTool(figma, label, args))
    const id = madeId(await recorded('geo_new', { x: 0, y: 0 }))
    await recorded('geo_apply', { frame_id: id, commands: 'circle c 50,50 20\nshape d --circle c' })
    const drawn = graph.getNode(id)?.pluginData
    expect(childrenOf(graph, id).map((child) => child.name)).toEqual(['Mark', 'Construction'])

    expect(editor.undo.undo()).toBe('geo_apply')
    expect(childrenOf(graph, id).map((child) => child.name)).toEqual(['Construction'])
    expect(readGeoConstruction(graph.getNode(id) ?? { pluginData: [] })?.shapes).toEqual([])
    expect(editor.undo.redo()).toBe('geo_apply')
    expect(graph.getNode(id)?.pluginData).toEqual(drawn)
    expect(childrenOf(graph, id).map((child) => child.name)).toEqual(['Mark', 'Construction'])
  })

  test('the tools refuse a frame that is not a logo frame and name geo_new', async () => {
    const { figma } = setupToolTest()
    const frame = figma.createFrame()
    expect(await runTool(figma, 'geo_query', { frame_id: frame.id, query: 'show' })).toEqual({
      error: `Node "${frame.id}" (${frame.name}) is not a logo frame; make one with geo_new`
    })
  })
})
