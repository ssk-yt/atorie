import { expect, test } from 'bun:test'

import {
  color,
  createGridScene,
  isUnsettled,
  pixelAt
} from '#core-tests/canvas/renderer/tiles/helpers'

import { getCanvasKit } from '@open-pencil/core/canvaskit'
import { expectDefined } from '@open-pencil/test-support/assert'

import { drawPlayed } from '#core/canvas/playback'

test('the canvas shows the played values while the document keeps its own', async () => {
  const ck = await getCanvasKit()
  const { graph, surface, renderer, pageId } = createGridScene(ck)
  const box = graph.createNode('RECTANGLE', pageId, {
    x: 600,
    y: 500,
    width: 100,
    height: 100,
    fills: color(1, 0, 0)
  })
  const draw = () => {
    for (let frame = 0; frame < 40; frame++) {
      let unsettled = false
      drawPlayed(renderer, graph, 'scene', () => {
        surface.getCanvas().clear(ck.WHITE)
        const result = renderer.tiledScene.renderFrame(renderer, surface.getCanvas(), graph, 1, 0)
        unsettled = isUnsettled(result)
      })
      if (!unsettled) return
    }
  }
  const red = [255, 0, 0, 255]
  const white = [255, 255, 255, 255]
  try {
    draw()
    expect(pixelAt(ck, surface, 650, 550)).toEqual(red)
    renderer.feedback.played = new Map([[box.id, { x: 100, width: 50 }]])
    draw()
    expect(pixelAt(ck, surface, 125, 550)).toEqual(red)
    expect(pixelAt(ck, surface, 650, 550)).toEqual(white)
    expect(expectDefined(graph.getNode(box.id), 'box')).toMatchObject({ x: 600, width: 100 })
    expect(graph.getAbsolutePosition(box.id).x).toBe(600)
    // Over: the canvas shows the document again, with nothing of the played values left.
    renderer.feedback.played = new Map()
    draw()
    expect(pixelAt(ck, surface, 125, 550)).toEqual(white)
    expect(pixelAt(ck, surface, 650, 550)).toEqual(red)
  } finally {
    renderer.destroy()
  }
})

test('a deleted layer stays on the canvas while it leaves, and never in the document', async () => {
  const ck = await getCanvasKit()
  const { graph, surface, renderer, pageId } = createGridScene(ck)
  const paint = { x: 600, y: 500, width: 100, height: 100 }
  const box = graph.createNode('RECTANGLE', pageId, { ...paint, fills: color(1, 0, 0) })
  const draw = () => {
    for (let frame = 0; frame < 40; frame++) {
      let unsettled = false
      drawPlayed(renderer, graph, 'scene', () => {
        surface.getCanvas().clear(ck.WHITE)
        const result = renderer.tiledScene.renderFrame(renderer, surface.getCanvas(), graph, 1, 0)
        unsettled = isUnsettled(result)
      })
      if (!unsettled) return
    }
  }
  try {
    draw()
    const siblings = [...expectDefined(graph.getNode(pageId), 'page').childIds]
    const copy = { ...box }
    graph.deleteNode(box.id)
    renderer.tiledScene.invalidateStructure(box.id, pageId)
    renderer.feedback.leaving = [{ layers: [copy], parentId: pageId, over: [] }]
    draw()
    expect(pixelAt(ck, surface, 650, 550)).toEqual([255, 0, 0, 255])
    expect(graph.getNode(box.id)).toBeUndefined()
    expect(graph.getNode(pageId)?.childIds).toEqual(siblings.filter((id) => id !== box.id))
    renderer.feedback.leaving = []
    draw()
    expect(pixelAt(ck, surface, 650, 550)).toEqual([255, 255, 255, 255])
  } finally {
    renderer.destroy()
  }
})
