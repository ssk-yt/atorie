import { describe, expect, test } from 'bun:test'

import { SceneGraph } from '@open-pencil/scene-graph'
import {
  checkParam,
  defaultParams,
  fitParams,
  orderedParams,
  patchParams,
  readCodeLayer,
  withCodeLayer,
  type CodeLayer,
  type ParamsSchema
} from '@open-pencil/scene-graph/code-layers'
import { OPEN_PENCIL_PLUGIN_DATA, pluginDataEntry } from '@open-pencil/scene-graph/plugin-data'

const SCHEMA: ParamsSchema = {
  type: 'object',
  properties: {
    duration: { type: 'number', minimum: 100, maximum: 3000, default: 900, 'x-ui': { unit: 'ms' } },
    lift: { type: 'integer', minimum: 0, maximum: 40, default: 8 },
    squash: { type: 'boolean', default: true },
    easing: { type: 'string', enum: ['linear', 'ease-out'], default: 'ease-out' },
    tint: { type: 'string', format: 'color', default: '#7c3aed' }
  },
  'x-ui': { order: ['tint', 'duration'] }
}

function layer(overrides: Partial<CodeLayer> = {}): CodeLayer {
  return {
    v: 1,
    runtime: 'iframe',
    code: '<div class="b"></div>',
    paramsSchema: SCHEMA,
    params: defaultParams(SCHEMA),
    defaults: defaultParams(SCHEMA),
    importmapOrigins: [],
    capabilities: ['seek', 'capture'],
    playback: { speed: 1, loop: true, hoverPlay: false, delayMs: 0 },
    createdAt: '2026-11-21T00:00:00.000Z',
    updatedAt: '2026-11-21T00:00:00.000Z',
    ...overrides
  }
}

describe('code layer plugin data', () => {
  test('a frame keeps its code layer, and a bad entry reads as none', () => {
    const graph = new SceneGraph()
    const page = graph.getPages()[0]
    const frame = graph.createNode('FRAME', page.id, { width: 220, height: 220 })
    graph.updateNode(frame.id, { pluginData: withCodeLayer(frame, layer()) })
    expect(readCodeLayer(graph.getNode(frame.id) ?? frame)?.params.duration).toBe(900)

    const broken = graph.createNode('FRAME', page.id, {
      pluginData: [
        { ...pluginDataEntry(OPEN_PENCIL_PLUGIN_DATA.codeLayer, layer()), value: '{"v":2}' }
      ]
    })
    expect(readCodeLayer(broken)).toBeUndefined()
  })

  test('an entry written before playback settings existed reads with the defaults', () => {
    const { playback: _, ...older } = layer()
    const entry = {
      ...pluginDataEntry(OPEN_PENCIL_PLUGIN_DATA.codeLayer, layer()),
      value: JSON.stringify(older)
    }
    expect(readCodeLayer({ pluginData: [entry] })?.playback).toEqual({
      speed: 1,
      loop: true,
      hoverPlay: false,
      delayMs: 0
    })
  })
})

describe('parameters', () => {
  test('a value outside the range, of the wrong type, or not a choice names its field', () => {
    const params = defaultParams(SCHEMA)
    expect(patchParams(SCHEMA, params, { duration: 50 })).toEqual({
      ok: false,
      field: 'duration',
      error: 'Below the minimum 100'
    })
    expect(patchParams(SCHEMA, params, { lift: 2.5 })).toMatchObject({ ok: false, field: 'lift' })
    expect(patchParams(SCHEMA, params, { easing: 'bounce' })).toMatchObject({
      ok: false,
      field: 'easing'
    })
    expect(patchParams(SCHEMA, params, { nope: 1 })).toMatchObject({ ok: false, field: 'nope' })
    expect(checkParam({ type: 'boolean', default: false }, 'yes').ok).toBe(false)
  })

  test('a patch it allows changes only the values it names', () => {
    const result = patchParams(SCHEMA, defaultParams(SCHEMA), { duration: 1500, squash: false })
    expect(result).toEqual({
      ok: true,
      params: { duration: 1500, lift: 8, squash: false, easing: 'ease-out', tint: '#7c3aed' }
    })
  })

  test('a changed schema keeps the values it still allows and defaults the rest', () => {
    const next: ParamsSchema = {
      type: 'object',
      properties: {
        duration: { type: 'number', minimum: 100, maximum: 1000, default: 600 },
        squash: { type: 'boolean', default: true },
        glow: { type: 'boolean', default: false }
      }
    }
    expect(fitParams(next, { duration: 1500, squash: false, lift: 3 })).toEqual({
      duration: 600,
      squash: false,
      glow: false
    })
  })

  test('the schema order comes first, then the rest as written', () => {
    expect(orderedParams(SCHEMA).map(([name]) => name)).toEqual([
      'tint',
      'duration',
      'lift',
      'squash',
      'easing'
    ])
  })
})
