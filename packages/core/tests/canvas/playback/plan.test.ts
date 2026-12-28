import { describe, expect, test } from 'bun:test'

import { SceneGraph, type Fill } from '@open-pencil/scene-graph'
import { expectDefined } from '@open-pencil/test-support/assert'

import { planEditPlayback, playbackPoint, playedValues, stillLeaving } from '#core/canvas/playback'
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

describe('playing an edit', () => {
  test('a layer goes from where it was to where it is, and is left alone after', () => {
    const { graph, pageId, play } = setup()
    const box = graph.createNode('RECTANGLE', pageId, { x: 0, y: 0, width: 100, height: 100 })
    const playback = expectDefined(
      play(() => graph.updateNode(box.id, { x: 200, width: 300 })),
      'playback'
    )
    expect(playedValues(graph, playback, 0).get(box.id)).toEqual({ x: 0, width: 100 })
    const { start, end } = expectDefined(playback.tracks[0], 'track')
    const half = playedValues(graph, playback, (start + end) / 2)
    expect(half.get(box.id)).toEqual({ x: 100, width: 200 })
    // The cursor holds the corner that is being dragged.
    expect(playbackPoint(graph, playback, (start + end) / 2, half)).toEqual({ x: 300, y: 100 })
    expect(playedValues(graph, playback, playback.total).size).toBe(0)
    expect(box).toMatchObject({ x: 200, width: 300 })
  })

  test('new layers wait out of sight, then are drawn one after another', () => {
    const { graph, pageId, play } = setup()
    let ids: string[] = []
    const playback = expectDefined(
      play(() => {
        const frame = graph.createNode('FRAME', pageId, {
          width: 400,
          height: 300,
          fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 1, visible: true }]
        })
        const title = graph.createNode('TEXT', frame.id, { text: 'Hello', width: 80, height: 20 })
        ids = [frame.id, title.id]
      }),
      'playback'
    )
    expect(playback.tracks.map(({ nodeId, kind }) => [nodeId, kind])).toEqual([
      [ids[0], 'grow'],
      [ids[1], 'type']
    ])
    const waiting = playedValues(graph, playback, 0)
    expect(ids.map((id) => waiting.get(id))).toEqual([{ opacity: 0 }, { opacity: 0 }])
    expect(expectDefined(playback.tracks[1], 'title').start).toBeGreaterThan(
      expectDefined(playback.tracks[0], 'frame').start
    )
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
    expect(playback.tracks.every(({ isNew }) => !isNew)).toBe(true)
    expect(playedValues(graph, playback, 0).get(title)?.text).toBe('Old')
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
    expect(playback.leaving).toHaveLength(1)
    expect(playback.leaving[0]).toMatchObject({
      parentId: card,
      over: [graph.getNode(card)?.childIds[0]]
    })
    expect(playback.leaving[0].layers.map(({ id }) => id)).toEqual([gone.id])
    expect(keep.id).not.toBe(gone.id)
    const { start, end } = expectDefined(
      playback.tracks.find(({ kind }) => kind === 'leave'),
      'track'
    )
    expect(playedValues(graph, playback, (start + end) / 2).get(gone.id)).toEqual({ opacity: 0.5 })
    expect(stillLeaving(playback, end)).toEqual([])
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
    const first = playedValues(graph, playback, 0)
    expect(made.map((id) => first.get(id)?.text)).toEqual(['two', 'one'])
    expect(playback.leaving).toEqual([])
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
    const { start, end } = expectDefined(playback.tracks[0], 'track')
    const half = expectDefined(playedValues(graph, playback, (start + end) / 2).get(box.id), 'half')
    expect(half.cornerRadius).toBe(10)
    expect(half.fills?.[0].gradientStops?.map(({ color }) => color.r)).toEqual([0.5, 0.5])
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

  test('a large edit stays within the time and the layers it may play', () => {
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
    expect(playback.tracks.length).toBeLessThanOrEqual(60)
    expect(playback.total).toBeLessThan(3000)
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
      expect(text.isWellFormed()).toBe(true)
      expect(styleRuns).toEqual([{ start: text.length - 2, length: 2, style }])
    }
  })
})
