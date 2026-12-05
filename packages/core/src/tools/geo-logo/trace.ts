import * as v from 'valibot'

import type { SceneNode } from '@open-pencil/scene-graph'
import { parseColor } from '@open-pencil/scene-graph/color'
import type { GeoConstruction } from '@open-pencil/scene-graph/geo-logo'

import type { FigmaAPI } from '#core/figma-api'
import { graphOf } from '#core/figma-api/graph'
import type { Resolved } from '#core/geo-logo/resolve'
import { TRACE_TOLERANCE, type TraceStats } from '#core/geo-logo/trace/build'
import type { Contour } from '#core/geo-logo/trace/contour'
import { runTrace } from '#core/geo-logo/trace/run'
import { withHeadlessExport } from '#core/io/formats/raster/headless'
import { defineTool, nodeNotFound, toolNumber } from '#core/tools/schema'

import { counts, logoFrame, saveLogo } from './frame'
import { silhouetteOutlines } from './silhouette'

/** The whole call, outlines to frame, stays within this, short of the app's 20 s cut-off. */
const DEADLINE_MS = 15_000
/** Room left between the sketch and a new logo frame beside it. */
const BESIDE_GAP = 80

/** Outlines moved by x' = k x + dx, y' = k y + dy. */
function moved(outlines: readonly Contour[], k: number, dx: number, dy: number): Contour[] {
  return outlines.map((c) => {
    const out = new Float64Array(c.length)
    for (let i = 0; i < c.length; i += 2) {
      out[i] = k * c[i] + dx
      out[i + 1] = k * c[i + 1] + dy
    }
    return out
  })
}

type Box = GeoConstruction['field']

function extent(outlines: readonly Contour[]): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity]
  for (const c of outlines) {
    for (let i = 0; i < c.length; i += 2) {
      box[0] = Math.min(box[0], c[i])
      box[1] = Math.min(box[1], c[i + 1])
      box[2] = Math.max(box[2], c[i])
      box[3] = Math.max(box[3], c[i + 1])
    }
  }
  return box
}

const round = (n: number, digits = 3) => Math.round(n * 10 ** digits) / 10 ** digits

/** The sketch's own box, or its ink where that spills over. */
function sketchBox(source: SceneNode, outlines: readonly Contour[]): Box {
  const ink = extent(outlines)
  return [
    Math.min(0, ink[0]),
    Math.min(0, ink[1]),
    Math.max(source.width, ink[2]),
    Math.max(source.height, ink[3])
  ]
}

/** The outlines fitted from `box` into `field`, centred, keeping their proportions. */
function intoField(outlines: readonly Contour[], box: Box, field: Box): Contour[] {
  const [x0, y0, x1, y1] = field
  const k = Math.min((x1 - x0) / (box[2] - box[0]), (y1 - y0) / (box[3] - box[1]))
  const dx = x0 + (x1 - x0 - k * (box[2] - box[0])) / 2 - k * box[0]
  const dy = y0 + (y1 - y0 - k * (box[3] - box[1])) / 2 - k * box[1]
  return moved(outlines, k, dx, dy)
}

/** A new frame on the page to the right of `source`, one pixel per unit of `field`. */
function newFrameBeside(figma: FigmaAPI, source: SceneNode, field: Box, name: string) {
  const graph = graphOf(figma)
  const at = graph.getAbsolutePosition(source.id)
  const made = figma.createFrame()
  made.name = name
  made.x = at.x + source.width + BESIDE_GAP
  made.y = at.y
  made.resize(field[2] - field[0], field[3] - field[1])
  graph.updateNode(made.id, {
    fills: [{ type: 'SOLID', color: parseColor('#FFFFFF'), opacity: 1, visible: true }],
    clipsContent: true
  })
  return graph.getNode(made.id)
}

function report(
  frame: SceneNode,
  construction: GeoConstruction,
  resolved: Resolved,
  stats: TraceStats
) {
  return {
    id: frame.id,
    name: frame.name,
    field: construction.field,
    unit: construction.unit,
    ...counts(resolved),
    problems: resolved.problems.length,
    pinned: stats.pinned,
    deviation: { mean: round(stats.deviation.mean), max: round(stats.deviation.max) },
    ...(stats.detail !== undefined && { detail: round(stats.detail) }),
    ...(stats.truncated && {
      truncated:
        'Time ran out before every smooth joint was drawn tangent; trace parts of the sketch separately, or simplify'
    })
  }
}

export const geoTrace = defineTool({
  name: 'geo_trace',
  description:
    'Rebuild a drawn silhouette from circular arcs and straight lines, as a logo construction. The ' +
    'node (a vector, or a frame or group of them) is read as ink: dark fills lay it, light fills ' +
    'cut it out, in paint order. Each outline is fitted with the fewest arcs and lines within the ' +
    'tolerance, joined tangent where it is smooth, with corners kept sharp; every arc’s circle and ' +
    'every line becomes a guide. Goes into frame_id (replacing its construction, fitted into its ' +
    'field) or into a new logo frame beside the node, its field the node’s own coordinates. Use ' +
    'simplify for a mark that must read small: it drops details below that share of the mark ' +
    'and stands feet on one ground line. Follow with geo_preview and geo_lint (a trace has many ' +
    'joints; lint counts the ones too frequent to list).',
  execution: { kind: 'async', mutation: 'document' },
  input: v.strictObject({
    node_id: v.pipe(v.string(), v.description('The silhouette to trace')),
    frame_id: v.optional(
      v.pipe(
        v.string(),
        v.description('A logo frame from geo_new to put the trace in (default: a new frame)')
      )
    ),
    simplify: v.optional(
      toolNumber(
        v.pipe(
          v.number(),
          v.minValue(0),
          v.maxValue(20),
          v.description(
            'Drop details smaller than this percent of the mark’s size (2–4 for icons; default: keep all)'
          )
        )
      )
    ),
    tol: v.optional(
      toolNumber(
        v.pipe(
          v.number(),
          v.gtValue(0),
          v.maxValue(20),
          v.description(
            'How far the arcs may stray from the outline, in thousandths of the mark’s size (default 0.35)'
          )
        )
      )
    ),
    ground: v.optional(
      v.pipe(
        v.boolean(),
        v.description(
          'With simplify: put points that nearly stand on the lowest line onto it (default true)'
        )
      )
    ),
    name: v.optional(
      v.pipe(v.string(), v.minLength(1), v.maxLength(200), v.description('Name of a new frame'))
    )
  }),
  execute: async (figma, args) => {
    const started = performance.now()
    const graph = graphOf(figma)
    const source = graph.getNode(args.node_id)
    if (!source) return nodeNotFound(args.node_id)
    const target = args.frame_id ? logoFrame(figma, args.frame_id) : null
    if (target && 'error' in target) return target
    const renderer = figma.renderer
    const sketched = renderer
      ? silhouetteOutlines(renderer, graph, source)
      : await withHeadlessExport(async (r) => silhouetteOutlines(r, graph, source))
    if (sketched.length === 0)
      return { error: `Node "${args.node_id}" (${source.name}) has no filled shapes to trace` }

    const box = sketchBox(source, sketched)
    const field: Box = target?.construction.field ?? box
    const traced = await runTrace(
      target ? intoField(sketched, box, field) : sketched,
      {
        tolerance: args.tol ?? TRACE_TOLERANCE,
        simplify: args.simplify || undefined,
        ground: args.ground ?? true
      },
      Math.max(1000, DEADLINE_MS - (performance.now() - started))
    )
    if (!traced) return { error: 'Nothing was left to trace: every outline was too small' }

    const frame = target
      ? graph.getNode(target.frame.id)
      : newFrameBeside(figma, source, field, args.name ?? `${source.name} (geo)`)
    if (!frame)
      return {
        error: target
          ? `The logo frame "${target.frame.id}" was deleted while tracing`
          : 'The frame could not be created'
      }
    const construction: GeoConstruction = { version: 1, field, ...traced.body }
    return report(frame, construction, saveLogo(graph, frame, construction), traced.stats)
  }
})
