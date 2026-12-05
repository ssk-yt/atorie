import type { Fill, SceneGraph, SceneNode, Stroke } from '@open-pencil/scene-graph'
import { parseColor } from '@open-pencil/scene-graph/color'
import type { GeoConstruction, GeoPosition } from '@open-pencil/scene-graph/geo-logo'
import { parseSVGPath } from '@open-pencil/scene-graph/parse-path'
import { transformVectorNetwork } from '@open-pencil/scene-graph/vector-network'

import { createBooleanOperation } from '#core/editor/structure/boolean'
import { formatG } from '#core/geo-logo/format'
import type { Guide } from '#core/geo-logo/intersect'
import { cubicPathData, runs, type PointMap } from '#core/geo-logo/outline'
import type { Resolved } from '#core/geo-logo/resolve'
import { MARK_INK } from '#core/geo-logo/svg'
import { computeAccurateBounds } from '#core/vector/curve-math'

/*
 * Drawing a logo frame from its construction (fork, docs/03 §1.6): `Mark`, the ink, and
 * `Construction`, the guides. Both are redrawn after every change; the mark's paint and opacity
 * and whether the guides show are kept.
 */

export const MARK_NAME = 'Mark'
export const CONSTRUCTION_NAME = 'Construction'

const GUIDE_STROKE: Stroke = {
  type: 'SOLID',
  color: { r: 0.91, g: 0.35, b: 0.05, a: 1 },
  opacity: 0.85,
  visible: true,
  weight: 1,
  align: 'CENTER'
}

/** A new mark's ink, the colour `geo_svg` writes. */
const INK_FILL: Fill = { type: 'SOLID', color: parseColor(MARK_INK), opacity: 1, visible: true }

function childNamed(graph: SceneGraph, frame: SceneNode, name: string): SceneNode | undefined {
  return graph.getChildren(frame.id).find((child) => child.name === name)
}

/** Where construction coordinates fall in the frame. */
export function fieldMap(frame: SceneNode, construction: GeoConstruction): PointMap {
  const [x0, y0, x1, y1] = construction.field
  const kx = frame.width / (x1 - x0)
  const ky = frame.height / (y1 - y0)
  return (p) => [(p[0] - x0) * kx, (p[1] - y0) * ky]
}

/** A vector layer drawing `d` (frame pixels) in `parentId`, placed at its bounds. */
function vectorLayer(
  graph: SceneGraph,
  parentId: string,
  name: string,
  d: string,
  props: Partial<SceneNode>
): SceneNode {
  const network = parseSVGPath(d)
  const bounds = computeAccurateBounds(network)
  return graph.createNode('VECTOR', parentId, {
    name,
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    vectorNetwork: transformVectorNetwork([1, 0, -bounds.x, 0, 1, -bounds.y, 0, 0, 1], network),
    ...props
  })
}

/** The part of the line through a and b inside the box, or null. */
function clipLine(
  a: GeoPosition,
  b: GeoPosition,
  box: GeoConstruction['field']
): [GeoPosition, GeoPosition] | null {
  const [x, y] = a
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  let t0 = -1e12
  let t1 = 1e12
  for (const [p, q] of [
    [-dx, x - box[0]],
    [dx, box[2] - x],
    [-dy, y - box[1]],
    [dy, box[3] - y]
  ]) {
    if (Math.abs(p) < 1e-12) {
      if (q < 0) return null
      continue
    }
    const t = q / p
    if (p < 0) t0 = Math.max(t0, t)
    else t1 = Math.min(t1, t)
  }
  if (t0 >= t1) return null
  return [
    [x + t0 * dx, y + t0 * dy],
    [x + t1 * dx, y + t1 * dy]
  ]
}

const at = (p: GeoPosition) => `(${formatG(p[0], 4)},${formatG(p[1], 4)})`

function guideName(id: string, g: Guide): string {
  if (g.type === 'circle') return `${id}: circle r=${formatG(g.r, 4)} @ ${at(g.c)}`
  const angle = (Math.atan2(g.q[1] - g.p[1], g.q[0] - g.p[0]) * 180) / Math.PI
  return `${id}: line ${formatG(angle, 4)}° through ${at(g.p)}`
}

function drawConstruction(
  graph: SceneGraph,
  frame: SceneNode,
  construction: GeoConstruction,
  resolved: Resolved
): void {
  const old = childNamed(graph, frame, CONSTRUCTION_NAME)
  const layer =
    old ??
    graph.createNode('FRAME', frame.id, {
      name: CONSTRUCTION_NAME,
      fills: [],
      clipsContent: false,
      locked: true
    })
  graph.updateNode(layer.id, { x: 0, y: 0, width: frame.width, height: frame.height })
  for (const child of graph.getChildren(layer.id)) graph.deleteNode(child.id)
  const f = fieldMap(frame, construction)
  const [x0, y0, x1, y1] = construction.field
  const kx = frame.width / (x1 - x0)
  const ky = frame.height / (y1 - y0)
  for (const [id, g] of Object.entries(resolved.guides)) {
    const name = guideName(id, g)
    if (g.type === 'circle') {
      const [cx, cy] = f(g.c)
      graph.createNode('ELLIPSE', layer.id, {
        name,
        x: cx - g.r * kx,
        y: cy - g.r * ky,
        width: 2 * g.r * kx,
        height: 2 * g.r * ky,
        fills: [],
        strokes: [GUIDE_STROKE]
      })
      continue
    }
    const ends = clipLine(g.p, g.q, construction.field)
    if (!ends) continue
    const [a, b] = ends.map((p) => f(p))
    vectorLayer(graph, layer.id, name, `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`, {
      fills: [],
      strokes: [GUIDE_STROKE]
    })
  }
  // The guides lie over the ink.
  graph.insertChildAt(layer.id, frame.id, graph.getChildren(frame.id).length)
}

function drawMark(
  graph: SceneGraph,
  frame: SceneNode,
  construction: GeoConstruction,
  resolved: Resolved
): void {
  const old = childNamed(graph, frame, MARK_NAME)
  const keep: Partial<SceneNode> = old
    ? { fills: old.fills, opacity: old.opacity, visible: old.visible }
    : { fills: [INK_FILL] }
  const index = old ? graph.getChildren(frame.id).indexOf(old) : 0
  if (old) graph.deleteNode(old.id)
  const parts = runs(resolved.shapes)
  const first = parts.findIndex((run) => run.op === 'add')
  if (first === -1) return
  const f = fieldMap(frame, construction)
  const fills = keep.fills ?? [INK_FILL]
  let ink: SceneNode | null = null
  for (const run of parts.slice(first)) {
    const name = `${run.op} ${run.ids.join(', ')}`
    const layer = vectorLayer(graph, frame.id, name, cubicPathData(run.outlines, f), { fills })
    ink = ink
      ? createBooleanOperation(
          graph,
          [ink, layer],
          frame.id,
          run.op === 'add' ? 'UNION' : 'SUBTRACT',
          undefined,
          { fills, strokes: [] }
        ).node
      : layer
  }
  if (!ink) return
  graph.updateNode(ink.id, { name: MARK_NAME, ...keep })
  graph.insertChildAt(ink.id, frame.id, index)
}

/** `Mark` and `Construction` drawn again from the construction. */
export function redrawLogo(
  graph: SceneGraph,
  frame: SceneNode,
  construction: GeoConstruction,
  resolved: Resolved
): void {
  drawMark(graph, frame, construction, resolved)
  drawConstruction(graph, frame, construction, resolved)
}
