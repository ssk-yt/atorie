import { describe, expect, test } from 'bun:test'

import { uniq } from 'es-toolkit'

import { SceneGraph, type Fill, type SceneNode } from '@open-pencil/scene-graph'
import { expectDefined } from '@open-pencil/test-support/assert'

import {
  createHand,
  giveEdit,
  handLeaving,
  handValues,
  handWork,
  moveHand,
  planEditPlayback,
  type EditPlayback
} from '#core/canvas/playback'
import { typedText } from '#core/canvas/playback/text'
import { captureDocumentChange } from '#core/editor/history/document-change'

const view = { x: 0, y: 0, width: 1000, height: 1000 }

function setup() {
  const graph = new SceneGraph()
  const pageId = expectDefined(graph.getPages()[0], 'page').id
  /** Plays what `edit` does to the graph. */
  const play = (edit: () => void) => {
    const finish = captureDocumentChange(graph, pageId)
    edit()
    return planEditPlayback(graph, finish(), { pageId, view })
  }
  return { graph, pageId, play }
}

/** A hand that makes `playback`, seen every 10 ms: what it holds, where it is, and what shows. */
function perform(graph: SceneGraph, playback: EditPlayback) {
  const hand = createHand()
  const caret = ({ text }: { text: string }) => ({ x: text.length * 10, y0: 0, y1: 20 })
  const stage = { graph, scale: 1, caret }
  giveEdit([hand], hand, playback, new Map())
  const seen = []
  while (hand.acts.length > 0 && seen.length < 5000) {
    moveHand(stage, hand, 10)
    seen.push({
      work: handWork(stage, hand),
      at: expectDefined(hand.at ?? undefined, 'place'),
      values: handValues(stage, hand),
      leaving: handLeaving(hand)
    })
  }
  return seen
}

describe('playing an edit', () => {
  test('the hand pulls the edge that moves, and leaves the layer as the document has it', () => {
    const { graph, pageId, play } = setup()
    const box = graph.createNode('RECTANGLE', pageId, { x: 0, y: 0, width: 100, height: 100 })
    const playback = expectDefined(
      play(() => graph.updateNode(box.id, { width: 300 })),
      'playback'
    )
    const seen = perform(graph, playback)
    for (const { at, values, work } of seen) {
      if (work?.holding) expect(at).toEqual({ x: values.get(box.id)?.width ?? 0, y: 50 })
    }
    expect(seen[0]?.values.get(box.id)?.width).toBeLessThan(110)
    expect(seen.at(-1)?.values.size).toBe(0)
    expect(box).toMatchObject({ width: 300 })
  })

  test('a button is dragged out, made longer, rounded, painted, and then its label typed', () => {
    const { graph, pageId, play } = setup()
    let button = ''
    let label = ''
    const playback = expectDefined(
      play(() => {
        button = graph.createNode('FRAME', pageId, {
          x: 100,
          y: 100,
          width: 300,
          height: 50,
          cornerRadius: 25,
          fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 1, a: 1 }, opacity: 1, visible: true }]
        }).id
        label = graph.createNode('TEXT', button, {
          x: 130,
          y: 15,
          text: 'Login',
          width: 40,
          height: 20
        }).id
      }),
      'playback'
    )
    const seen = perform(graph, playback)
    const held = seen.flatMap(({ work, at, values }) =>
      work?.holding ? [{ work, at, values }] : []
    )
    expect(uniq(held.map(({ work }) => `${work.nodeId} ${work.gesture}`))).toEqual([
      `${button} draw`,
      `${button} round`,
      `${button} paint`,
      `${label} type`
    ])
    const during = (gesture: string) => held.filter(({ work }) => work.gesture === gesture)

    let square = false
    for (const { at, values } of during('draw')) {
      const { width = 300, height = 50, cornerRadius } = values.get(button) ?? {}
      // The corner drawn is under the cursor, and square until it is rounded.
      expect(at.x).toBeCloseTo(100 + width)
      expect(at.y).toBeCloseTo(100 + height)
      expect(cornerRadius).toBe(0)
      square ||= width < 50 && width === height
    }
    expect(square).toBe(true)
    // The handle inside the corner is dragged from near it to the middle of the round end.
    const dragged = during('round').map(({ at }) => at)
    expect(dragged[0].x).toBeGreaterThan(391)
    expect(dragged.at(-1)?.x).toBeLessThan(376)
    for (const at of dragged) expect(400 - at.x).toBeCloseTo(150 - at.y)

    // Nothing of the label before the button is done.
    for (const { work, values } of seen)
      if (work?.nodeId === button) expect(values.get(label)).toEqual({ opacity: 0 })
    const texts: string[] = []
    for (const { work, at, values } of during('type')) {
      const text = values.get(label)?.text ?? ''
      expect(work.caret).toEqual({ x: 230 + text.length * 10, y0: 115, y1: 135 })
      expect(at).toEqual({ x: 230 + text.length * 10, y: 135 })
      if (texts.at(-1) !== text) texts.push(text)
    }
    expect(texts.slice(0, 5)).toEqual(['', 'L', 'Lo', 'Log', 'Logi'])
  })

  test('a corner that changes is rounded by its own handle, a pill bit by bit', () => {
    const { graph, pageId, play } = setup()
    const add = (more: Partial<SceneNode>) =>
      graph.createNode('RECTANGLE', pageId, { x: 0, y: 0, width: 100, height: 40, ...more }).id
    const [sheet, pill] = [add({}), add({ y: 100 })]
    const round = (id: string, change: Partial<SceneNode>) =>
      perform(
        graph,
        expectDefined(
          play(() => graph.updateNode(id, change)),
          'playback'
        )
      ).filter(({ work }) => work?.holding && work.gesture === 'round')

    const top = { topLeftRadius: 12, topRightRadius: 12 }
    for (const { at } of round(sheet, { independentCorners: true, ...top })) {
      expect(at.x).toBeGreaterThan(50)
      expect(at.y).toBeLessThan(20)
    }
    const radii = round(pill, { cornerRadius: 999 }).map(
      ({ values }) => values.get(pill)?.cornerRadius ?? 999
    )
    expect(radii.filter((radius) => radius > 2 && radius < 18).length).toBeGreaterThan(10)
  })

  test('new layers are made in the order they are read, not the one they were created in', () => {
    const { graph, pageId, play } = setup()
    const frame = graph.createNode('FRAME', pageId, { width: 300, height: 300 })
    const inner = graph.createNode('FRAME', frame.id, { width: 300, height: 100, fills: [] })
    let ids: string[] = []
    const playback = play(() => {
      const last = graph.createNode('RECTANGLE', frame.id, { y: 200, width: 50, height: 50 })
      const first = graph.createNode('RECTANGLE', inner.id, { width: 50, height: 50 })
      ids = [first.id, last.id]
    })
    expect(playback?.acts.map(({ nodeId }) => nodeId)).toEqual(ids)
  })

  test('the hand leaves out what has nothing to see yet', () => {
    const { graph, pageId, play } = setup()
    const playback = play(() => {
      graph.createNode('FRAME', pageId, { width: 300, height: 50, fills: [] })
      graph.createNode('TEXT', pageId, { text: '', width: 100, height: 20 })
    })
    expect(playback).toBeNull()
  })

  test('what the layout moves goes along with the layer the hand changes', () => {
    const { graph, pageId, play } = setup()
    const list = graph.createNode('FRAME', pageId, {
      width: 200,
      height: 300,
      layoutMode: 'VERTICAL'
    })
    const field = graph.createNode('RECTANGLE', list.id, { width: 200, height: 40 })
    const below = graph.createNode('RECTANGLE', list.id, { y: 40, width: 200, height: 40 })
    const playback = expectDefined(
      play(() => {
        graph.updateNode(field.id, { height: 80 })
        graph.updateNode(below.id, { y: 80 })
      }),
      'playback'
    )
    expect(playback.acts.map(({ nodeId }) => nodeId)).toEqual([field.id])
    for (const { values } of perform(graph, playback)) {
      const { height = 80 } = values.get(field.id) ?? {}
      expect(values.get(below.id)?.y ?? 80).toBeCloseTo(height)
    }
  })

  test('a frame rendered over another turns into it rather than starting from nothing', () => {
    const { graph, pageId, play } = setup()
    const old = graph.createNode('FRAME', pageId, { name: 'Card', width: 200, height: 100 })
    graph.createNode('TEXT', old.id, { name: 'Title', text: 'Old', width: 50, height: 20 })
    let title = ''
    const playback = expectDefined(
      play(() => {
        graph.deleteNode(old.id)
        const card = graph.createNode('FRAME', pageId, { name: 'Card', width: 300, height: 100 })
        title = graph.createNode('TEXT', card.id, {
          name: 'Title',
          text: 'New',
          width: 50,
          height: 20
        }).id
      }),
      'playback'
    )
    expect(playback.acts.every(({ isNew }) => !isNew)).toBe(true)
    expect(perform(graph, playback)[0]?.values.get(title)?.text).toBe('Old')
  })

  test('a deleted layer fades out where it lay, in the frame that replaced its own', () => {
    const { graph, pageId, play } = setup()
    const old = graph.createNode('FRAME', pageId, { name: 'Card', width: 200, height: 100 })
    const keep = graph.createNode('RECTANGLE', old.id, { name: 'A', width: 50, height: 20 })
    const gone = graph.createNode('ELLIPSE', old.id, { name: 'B', width: 50, height: 20 })
    let card = ''
    const playback = expectDefined(
      play(() => {
        graph.deleteNode(old.id)
        card = graph.createNode('FRAME', pageId, { name: 'Card', width: 200, height: 100 }).id
        graph.createNode('RECTANGLE', card, { name: 'A', width: 50, height: 20 })
      }),
      'playback'
    )
    const leaving = playback.acts.flatMap((act) => act.leaving)
    expect(leaving).toHaveLength(1)
    expect(leaving[0]).toMatchObject({
      parentId: card,
      over: [graph.getNode(card)?.childIds[0]]
    })
    expect(leaving[0]?.layers.map(({ id }) => id)).toEqual([gone.id])
    expect(keep.id).not.toBe(gone.id)
    const fades = perform(graph, playback).map(
      ({ values, leaving: left }) => left.length > 0 && values.get(gone.id)?.opacity
    )
    expect(fades.some((opacity) => opacity !== false && (opacity ?? 1) < 0.6)).toBe(true)
    expect(fades.at(-1)).toBe(false)
    expect(graph.getNode(gone.id)).toBeUndefined()
  })

  test('layers a kept frame swaps turn into each other, by name before order', () => {
    const { graph, pageId, play } = setup()
    const frame = graph.createNode('FRAME', pageId, { width: 200, height: 100 })
    const text = (name: string, content: string) =>
      graph.createNode('TEXT', frame.id, { name, text: content, width: 50, height: 20 }).id
    const old = [text('A', 'one'), text('B', 'two')]
    let made: string[] = []
    const playback = expectDefined(
      play(() => {
        for (const id of old) graph.deleteNode(id)
        made = [text('C', 'three'), text('A', 'four')]
      }),
      'playback'
    )
    const first = perform(graph, playback)[0]?.values
    expect(made.map((id) => first?.get(id)?.text)).toEqual(['two', 'one'])
    expect(playback.acts.flatMap(({ leaving }) => leaving)).toEqual([])
  })

  test('a gradient, a shadow, and a corner run between their values', () => {
    const { graph, pageId, play } = setup()
    const paint = (r: number): Fill => ({
      type: 'GRADIENT_LINEAR',
      color: { r, g: 0, b: 0, a: 1 },
      opacity: 1,
      visible: true,
      gradientStops: [
        { color: { r, g: 0, b: 0, a: 1 }, position: 0 },
        { color: { r, g: 0, b: 1, a: 1 }, position: 1 }
      ]
    })
    const box = graph.createNode('RECTANGLE', pageId, {
      width: 100,
      height: 100,
      cornerRadius: 0,
      fills: [paint(0)]
    })
    const playback = expectDefined(
      play(() => graph.updateNode(box.id, { cornerRadius: 20, fills: [paint(1)] })),
      'playback'
    )
    const seen = perform(graph, playback).map(({ values }) => values.get(box.id))
    expect(seen.some((shown) => (shown?.cornerRadius ?? 0) > 5 && shown?.cornerRadius !== 20)).toBe(
      true
    )
    const reds = seen.flatMap((shown) => {
      const stops = shown?.fills?.[0]?.gradientStops ?? []
      expect(new Set(stops.map(({ color }) => color.r)).size).toBeLessThan(2)
      return stops.slice(0, 1).map(({ color }) => color.r)
    })
    expect(reds).toEqual(reds.toSorted((a, b) => a - b))
    expect(reds.some((red) => red > 0.3 && red < 0.7)).toBe(true)
  })

  test('what is off screen, on another page, or skipped shows at once', () => {
    const { graph, pageId, play } = setup()
    const far = graph.createNode('RECTANGLE', pageId, { x: 5000, width: 10, height: 10 })
    expect(play(() => graph.updateNode(far.id, { x: 6000 }))).toBeNull()
    const other = graph.addPage('Other')
    const there = graph.createNode('RECTANGLE', other.id, { width: 10, height: 10 })
    expect(play(() => graph.updateNode(there.id, { x: 50 }))).toBeNull()
  })

  test('what is too small on screen to follow shows at once', () => {
    const { graph, pageId } = setup()
    const text = graph.createNode('TEXT', pageId, {
      text: 'a',
      fontSize: 12,
      width: 300,
      height: 20
    })
    const edit = (scale: number, content: string) => {
      const finish = captureDocumentChange(graph, pageId)
      graph.updateNode(text.id, { text: content })
      return planEditPlayback(graph, finish(), { pageId, view, scale })
    }
    expect(edit(1, 'b')).not.toBeNull()
    expect(edit(0.2, 'c')).toBeNull()
    const finish = captureDocumentChange(graph, pageId)
    graph.updateNode(text.id, { x: 50 })
    const change = finish()
    expect(planEditPlayback(graph, change, { pageId, view, scale: 0.2 })).not.toBeNull()
    expect(planEditPlayback(graph, change, { pageId, view, scale: 0.04 })).toBeNull()
  })

  test('a large edit has the hand make so many layers, and the rest with them', () => {
    const { graph, pageId, play } = setup()
    const playback = expectDefined(
      play(() => {
        const frame = graph.createNode('FRAME', pageId, { width: 900, height: 900 })
        for (let row = 0; row < 40; row++) {
          const line = graph.createNode('FRAME', frame.id, { y: row * 20, width: 900, height: 20 })
          for (let index = 0; index < 20; index++) {
            graph.createNode('RECTANGLE', line.id, { x: index * 20, width: 10, height: 10 })
          }
        }
      }),
      'playback'
    )
    expect(playback.acts.length).toBeLessThanOrEqual(60)
  })
})

describe('typing', () => {
  test('deletes what went, types what is new, and keeps the rest', () => {
    const node = { text: 'Save the file', styleRuns: [] }
    expect(typedText(node, 'Save a file', 0).text).toBe('Save a file')
    expect(typedText(node, 'Save a file', 1).text).toBe('Save the file')
    const midway = typedText(node, 'Save a file', 0.6).text
    expect(midway.startsWith('Save ')).toBe(true)
    expect(midway.endsWith(' file')).toBe(true)
  })

  test('never cuts an emoji, and keeps the end in its style', () => {
    const style = { fontSize: 30 }
    const node = { text: 'ab😀😀cd', styleRuns: [{ start: 6, length: 2, style }] }
    for (let step = 0; step <= 20; step++) {
      const { text, styleRuns } = typedText(node, 'abcd', step / 20)
      expect(text).not.toMatch(/\p{Surrogate}/u)
      expect(styleRuns).toEqual([{ start: text.length - 2, length: 2, style }])
    }
  })
})
