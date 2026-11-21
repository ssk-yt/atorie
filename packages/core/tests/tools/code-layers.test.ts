import { describe, expect, test } from 'bun:test'

import { FigmaAPI } from '@open-pencil/core/figma-api'
import { SceneGraph } from '@open-pencil/scene-graph'
import { readCodeLayer } from '@open-pencil/scene-graph/code-layers'

import {
  createCodeLayer,
  getCodeLayer,
  setCodeLayerParams,
  updateCodeLayer
} from '#core/tools/code-layers'

/** The ID a creation answered with, or the test fails with what it answered instead. */
function madeId(result: unknown): string {
  if (result && typeof result === 'object' && 'id' in result && typeof result.id === 'string')
    return result.id
  throw new Error(`Not made: ${JSON.stringify(result)}`)
}

const SCHEMA = {
  type: 'object',
  properties: {
    duration: {
      type: 'number',
      minimum: 100,
      maximum: 3000,
      default: 900,
      'x-ui': { label: '長さ', unit: 'ms' }
    },
    lift: {
      type: 'number',
      minimum: 0,
      maximum: 40,
      default: 8,
      'x-ui': { label: '浮かせる高さ', unit: 'px' }
    }
  }
}
const CODE =
  '<button class="b">Hover</button><style>.b{translate:0 calc(var(--p-lift) * -1px)}</style>'

function create(figma: FigmaAPI, extra: Record<string, unknown> = {}) {
  return createCodeLayer.execute(figma, {
    name: 'Lift',
    x: 0,
    y: 0,
    width: 220,
    height: 220,
    code: CODE,
    params_schema: SCHEMA,
    ...extra
  })
}

describe('code layer tools', () => {
  test('a code layer is a frame holding its code, values, and the poster the app took', async () => {
    const graph = new SceneGraph()
    const figma = new FigmaAPI(graph)
    const made = await create(figma, {
      params: { lift: 12 },
      host: { poster_image: 'abc123', poster_at_ms: 0, thread: 't_0123456789abcdef' }
    })
    const id = madeId(made)
    const node = graph.getNode(id)
    expect(node?.type).toBe('FRAME')
    expect(node?.fills[0]).toMatchObject({ type: 'IMAGE', imageHash: 'abc123' })
    const layer = node && readCodeLayer(node)
    expect(layer?.params).toEqual({ duration: 900, lift: 12 })
    expect(layer?.defaults).toEqual({ duration: 900, lift: 8 })
    expect(layer?.poster?.imageHash).toBe('abc123')
    expect(layer?.generatedBy).toEqual({ thread: 't_0123456789abcdef', run: undefined })
    expect(await getCodeLayer.execute(figma, { id: id })).toMatchObject({ code: CODE })
  })

  test('without the app the layer shows the empty stage until it has a poster', async () => {
    const graph = new SceneGraph()
    const made = await create(new FigmaAPI(graph))
    const id = madeId(made)
    expect(graph.getNode(id)?.fills[0]?.type).toBe('SOLID')
  })

  test('values outside the schema are refused with the field, and a bad schema says why', async () => {
    const figma = new FigmaAPI(new SceneGraph())
    expect(await create(figma, { params: { lift: 99 } })).toMatchObject({ field: 'lift' })
    expect(
      await create(figma, {
        params_schema: { type: 'object', properties: { x: { type: 'date' } } }
      })
    ).toMatchObject({
      error: expect.stringContaining('params_schema is not valid')
    })
    const made = await create(figma)
    const id = madeId(made)
    expect(await setCodeLayerParams.execute(figma, { id: id, patch: { duration: 50 } })).toEqual({
      error: 'Below the minimum 100',
      field: 'duration'
    })
    expect(await setCodeLayerParams.execute(figma, { id: id, patch: { duration: 1500 } })).toEqual({
      params: { duration: 1500, lift: 8 }
    })
  })

  test('a new schema keeps the values it still allows', async () => {
    const graph = new SceneGraph()
    const figma = new FigmaAPI(graph)
    const made = await create(figma, { params: { duration: 2000, lift: 20 } })
    const id = madeId(made)
    const schema = {
      type: 'object',
      properties: {
        duration: SCHEMA.properties.duration,
        glow: { type: 'boolean', default: true, 'x-ui': { label: '光る' } }
      }
    }
    expect(await updateCodeLayer.execute(figma, { id: id, params_schema: schema })).toMatchObject({
      params: { duration: 2000, glow: true }
    })
    expect(await updateCodeLayer.execute(figma, { id: graph.getPages()[0].id })).toMatchObject({
      error: expect.stringContaining('is not a code layer')
    })
  })
})
