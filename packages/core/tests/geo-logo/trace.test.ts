import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

import { attachTestRenderer } from '#core-tests/helpers/figma-api'
import { geoFixturePath, readGeoFixture } from '#core-tests/helpers/geo-logo/fixtures'
import {
  nearestDistances,
  outlinePoints,
  polylinePoints
} from '#core-tests/helpers/geo-logo/outline-distance'
import { runTool, setupToolTest } from '#core-tests/helpers/tools'
import * as v from 'valibot'

import { readGeoConstruction } from '@open-pencil/scene-graph/geo-logo'

import { graphOf } from '#core/figma-api/graph'
import { resolve, shapesBox, type Resolved } from '#core/geo-logo/resolve'
import { createTraceRunner } from '#core/geo-logo/trace/run'
import { silhouetteOutlines } from '#core/tools/geo-logo/silhouette'

/*
 * The trace's acceptance (handoff README 7.1): sketches an agent drew, imported as SVG and traced
 * with geo_trace, against the sketches themselves and against the prototype's traces of them.
 */

const SKETCHES = ['butterfly', 'gorilla', 'lion', 'stag'] as const

const pythonTraceSchema = v.looseObject({
  guides: v.record(v.string(), v.looseObject({ type: v.string() }))
})

function madeId(result: unknown): string {
  if (result && typeof result === 'object' && 'id' in result && typeof result.id === 'string')
    return result.id
  throw new Error(`Not made: ${JSON.stringify(result)}`)
}

async function sketch(name: string) {
  const { figma } = setupToolTest()
  const renderer = await attachTestRenderer(figma)
  const svg = readFileSync(geoFixturePath('trace', `${name}.sketch.svg`), 'utf8')
  const id = madeId(await runTool(figma, 'import_svg', { svg }))
  return { figma, renderer, id }
}

async function traced(name: string, args: Record<string, unknown> = {}) {
  const made = await sketch(name)
  const started = performance.now()
  const result = await runTool(made.figma, 'geo_trace', { node_id: made.id, ...args })
  const ms = performance.now() - started
  const frame = graphOf(made.figma).getNode(madeId(result))
  const construction = frame && readGeoConstruction(frame)
  if (!construction) throw new Error(`No construction: ${JSON.stringify(result)}`)
  return { ...made, result, ms, construction, resolved: resolve(construction) }
}

/** Arcs sweeping more than this many degrees: discs, unless they are meant as knobs. */
function discs(resolved: Resolved, degrees = 300) {
  return resolved.shapes
    .flatMap((shape) => shape.prims)
    .filter((p) => p.type === 'arc' && (p.delta * 180) / Math.PI > degrees)
}

describe('geo_trace on the prototype’s sketches', () => {
  for (const name of SKETCHES) {
    test(`${name}: stays on the sketch, with as many pieces as the prototype`, async () => {
      const { figma, renderer, id, result, construction, resolved } = await traced(name)
      expect(resolved.problems).toEqual([])
      expect(result).toMatchObject({ problems: 0 })
      const node = graphOf(figma).getNode(id)
      if (!node) throw new Error('The sketch is gone')
      expect(construction.field).toEqual([0, 0, node.width, node.height])

      // Both ways, in the sketch's 1000-unit coordinates.
      const sketchPoints = polylinePoints(silhouetteOutlines(renderer, graphOf(figma), node), 0.05)
      const tracedPoints = outlinePoints(resolved.shapes, 0.05)
      for (const [from, to] of [
        [sketchPoints, tracedPoints],
        [tracedPoints, sketchPoints]
      ]) {
        const d = nearestDistances(from, to)
        expect(d.mean).toBeLessThanOrEqual(0.15)
        expect(d.max).toBeLessThanOrEqual(1.5)
      }

      const python = Object.values(
        readGeoFixture(pythonTraceSchema, 'trace', `${name}.python-trace.json`).guides
      )
      const prims = resolved.shapes.flatMap((shape) => shape.prims)
      const arcs = prims.filter((p) => p.type === 'arc').length
      const pythonArcs = python.filter((g) => g.type === 'circle').length
      expect(arcs / pythonArcs).toBeWithin(0.7, 1.3)
      expect(prims.length / python.length).toBeWithin(0.7, 1.3)
    })
  }

  test('draws no stray discs, but keeps the round knobs on the butterfly’s antennae', async () => {
    for (const name of SKETCHES) {
      const { resolved } = await traced(name)
      const found = discs(resolved)
      if (name !== 'butterfly') {
        expect(found).toEqual([])
        continue
      }
      // One knob at the top of each antenna.
      expect(found).toHaveLength(2)
      for (const knob of found) {
        if (knob.type !== 'arc') continue
        expect(knob.c[1]).toBeLessThan(100)
        expect(knob.r).toBeWithin(25, 45)
      }
    }
  })

  test('traces a gorilla-sized sketch in well under the tool’s deadline', async () => {
    // 2 s on the machine the fork is developed on; CI's runners are slower.
    const { ms } = await traced('gorilla')
    expect(ms).toBeLessThan(5000)
  })

  for (const [name, feet] of [
    ['gorilla', 4],
    ['lion', 3]
  ] as const) {
    test(`${name} simplified: the feet stand on one ground line, heels and toes sharp`, async () => {
      const { resolved, result, construction } = await traced(name, { simplify: 2.5 })
      expect(result).toMatchObject({ problems: 0 })
      const box = shapesBox(resolved.shapes)
      const guide = construction.guides.ground
      if (!box || guide?.type !== 'line') throw new Error('No ground')
      // The ground guide is the mark's lowest line, and every sole lies exactly on it.
      expect(guide.p[1]).toBeCloseTo(box[3], 9)
      const soles = resolved.shapes.flatMap((shape) =>
        shape.prims.flatMap((p, i) =>
          p.type === 'line' && p.a[1] > box[3] - 1 && p.b[1] > box[3] - 1
            ? [{ p, next: shape.prims[(i + 1) % shape.prims.length] }]
            : []
        )
      )
      expect(soles.length).toBeGreaterThanOrEqual(feet)
      for (const { p, next } of soles) {
        expect([p.a[1], p.b[1]]).toEqual([guide.p[1], guide.p[1]])
        expect(Math.abs(p.turn)).toBeGreaterThan(30)
        expect(Math.abs(next.turn)).toBeGreaterThan(30)
      }
    })
  }
})

describe('geo_trace', () => {
  test('fits the trace into an existing logo frame’s field', async () => {
    const { figma, id } = await sketch('stag')
    const frame = madeId(
      await runTool(figma, 'geo_new', { x: 0, y: 0, size: 300, field: [0, 0, 100, 50] })
    )
    const result = await runTool(figma, 'geo_trace', { node_id: id, frame_id: frame, simplify: 3 })
    expect(result).toMatchObject({ id: frame, field: [0, 0, 100, 50], problems: 0 })
    const node = graphOf(figma).getNode(frame)
    const construction = node && readGeoConstruction(node)
    if (!construction) throw new Error('No construction')
    const box = shapesBox(resolve(construction).shapes)
    if (!box) throw new Error('No ink')
    expect(box[0]).toBeGreaterThanOrEqual(-0.5)
    expect(box[1]).toBeGreaterThanOrEqual(-0.5)
    expect(box[2]).toBeLessThanOrEqual(100.5)
    expect(box[3]).toBeLessThanOrEqual(50.5)
    // The 1000-unit sketch fills the 50-unit height.
    expect(box[3] - box[1]).toBeGreaterThan(40)
  })

  test('puts a new frame beside the sketch, its field the sketch’s coordinates', async () => {
    const { figma, id } = await sketch('butterfly')
    const result = await runTool(figma, 'geo_trace', { node_id: id, name: 'Butterfly' })
    const graph = graphOf(figma)
    const source = graph.getNode(id)
    const frame = graph.getNode(madeId(result))
    if (!source || !frame) throw new Error('Missing')
    expect(frame.name).toBe('Butterfly')
    expect(frame.x).toBe(graph.getAbsolutePosition(id).x + source.width + 80)
    expect(frame.width).toBe(source.width)
    expect(graph.getChildren(frame.id).map((child) => child.name)).toEqual(['Mark', 'Construction'])
  })

  test('answers why when there is nothing to trace', async () => {
    const { figma } = setupToolTest()
    await attachTestRenderer(figma)
    const empty = figma.createFrame()
    expect(await runTool(figma, 'geo_trace', { node_id: empty.id })).toEqual({
      error: `Node "${empty.id}" (${empty.name}) has no filled shapes to trace`
    })
    expect(await runTool(figma, 'geo_trace', { node_id: 'nope' })).toMatchObject({
      error: expect.stringContaining('nope')
    })
    const { id } = await sketch('stag')
    expect(
      await runTool(figma, 'geo_trace', { node_id: empty.id, frame_id: empty.id })
    ).toMatchObject({ error: expect.stringContaining('is not a logo frame') })
    expect(id).toBeString()
  })

  test('runs in place when its worker cannot start', async () => {
    const run = createTraceRunner(
      () => new Worker(new URL('./missing-worker.js', import.meta.url), { type: 'module' })
    )
    const square = Float64Array.from([0, 0, 100, 0, 100, 100, 0, 100])
    const result = await run([square], { tolerance: 0.35, ground: false }, 5000)
    expect(result?.stats).toMatchObject({ outlines: 1, lines: 4, arcs: 0 })
  })
})
