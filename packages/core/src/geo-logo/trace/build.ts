import type {
  GeoConstructionBody,
  GeoGuide,
  GeoPathEntry,
  GeoPoint,
  GeoPosition,
  GeoShape
} from '@open-pencil/scene-graph/geo-logo'

import type { RasterView } from '#core/geo-logo/raster'
import { resolve, shapesBox } from '#core/geo-logo/resolve'

import { TRACE_SIZE, area, contains, corners, resample, simplified, type Contour } from './contour'
import { refine, type TracedPrimitive } from './refine'

/*
 * A silhouette's outlines to a construction (fork, docs/03 §1.6), as the prototype's `lg trace`
 * (`c_trace`) builds one: each outline is fitted with arcs and lines, each arc's circle and each
 * line becomes a guide, each joint the intersection of its two guides, and outlines nested an odd
 * number of times deep are cut.
 */

export interface TraceOptions {
  /** How far the fit may stray from the outline, in working pixels (the mark is ~1000 across). */
  tolerance: number
  /** Drop details smaller than this share of the mark's size, in percent. */
  simplify?: number
  /** With simplify: put points that nearly stand on the lowest line onto it. */
  ground: boolean
}

export const TRACE_TOLERANCE = 0.35
/** Specks smaller than this, in square working pixels, are not traced. */
const MIN_AREA = 12
/** A joint whose intersection lands further than this from the fit, in working pixels, is pinned. */
const PIN = 0.02
/** A fitted line whose ends are both this near the ground, in working pixels, is a sole. */
const SOLE = 1
/** The guide every sole lies on. */
const GROUND = 'ground'

export interface TraceStats {
  outlines: number
  arcs: number
  lines: number
  /** Joints kept at their fitted place, where their guides meet too nearly tangent to trust. */
  pinned: number
  /** How far the outlines' samples stray from the fit, in construction units. */
  deviation: { mean: number; max: number }
  /** The smallest detail kept, in construction units, with simplify. */
  detail?: number
  /** Time ran out before the joints were drawn fully tangent. */
  truncated: boolean
}

/** The working space: construction (x0, y0) at its origin, `k` working pixels per unit. */
type Frame = RasterView

function frameOf(contours: readonly Contour[]): Frame | null {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const c of contours) {
    for (let i = 0; i < c.length; i += 2) {
      x0 = Math.min(x0, c[i])
      x1 = Math.max(x1, c[i])
      y0 = Math.min(y0, c[i + 1])
      y1 = Math.max(y1, c[i + 1])
    }
  }
  const size = Math.max(x1 - x0, y1 - y0)
  return size > 0 ? { x0, y0, k: TRACE_SIZE / size } : null
}

/** Construction units back from working pixels. */
function unworked(body: GeoConstructionBody, f: Frame): GeoConstructionBody {
  const p = (q: GeoPosition): GeoPosition => [q[0] / f.k + f.x0, q[1] / f.k + f.y0]
  const guides: Record<string, GeoGuide> = {}
  for (const [id, g] of Object.entries(body.guides)) {
    if (g.type === 'circle') guides[id] = { type: 'circle', c: p(g.c), r: g.r / f.k }
    else if (g.type === 'line') guides[id] = { type: 'line', p: p(g.p), q: p(g.q) }
  }
  const points: Record<string, GeoPoint> = {}
  for (const [id, q] of Object.entries(body.points)) {
    if ('at' in q) points[id] = { at: p(q.at) }
    else if ('a' in q) points[id] = { a: q.a, b: q.b, ...(q.near && { near: p(q.near) }) }
  }
  return { unit: body.unit, guides, points, shapes: body.shapes }
}

/** Whether `p` is a line standing on the ground at height `ground`. */
function sole(p: TracedPrimitive, ground: number | undefined): boolean {
  return (
    ground !== undefined &&
    p.type === 'line' &&
    Math.abs(p.a[1] - ground) < SOLE &&
    Math.abs(p.b[1] - ground) < SOLE &&
    Math.abs(p.b[0] - p.a[0]) >= SOLE
  )
}

function addOutline(
  body: GeoConstructionBody,
  prims: readonly TracedPrimitive[],
  first: number,
  op: 'add' | 'cut',
  ground: number | undefined
): void {
  // Soles all lie on one ground guide, so the feet stand on exactly the same line.
  const ids = prims.map((p, k) => (sole(p, ground) ? GROUND : `g${first + k}`))
  const path: GeoPathEntry[] = []
  for (const [k, p] of prims.entries()) {
    if (ids[k] === GROUND && ground !== undefined) {
      body.guides[GROUND] = { type: 'line', p: [0, ground], q: [1, ground] }
    } else
      body.guides[ids[k]] =
        p.type === 'arc' && p.c && p.r
          ? { type: 'circle', c: p.c, r: p.r }
          : { type: 'line', p: p.a, q: p.b }
    const pid = `p${first + k}`
    const before = ids.at(k - 1) ?? ids[k]
    const onGround = ground !== undefined && (before === GROUND || ids[k] === GROUND)
    const near: [number, number] = onGround ? [p.a[0], ground] : p.a
    // Two soles running on, one after the other, meet somewhere along the ground.
    body.points[pid] = before === ids[k] ? { at: near } : { a: before, b: ids[k], near }
    path.push([pid, ids[k], p.type === 'arc' ? (p.sweep ? 'cw' : 'ccw') : null])
  }
  const shape: GeoShape = { id: `s${body.shapes.length}`, op, path }
  body.shapes.push(shape)
}

/** Joints whose intersection strays from where the fit put them keep that place instead. */
function pinned(body: GeoConstructionBody): number {
  const resolved = resolve(body)
  let count = 0
  for (const [id, p] of Object.entries(body.points)) {
    if (!('near' in p) || !p.near) continue
    const q = Object.hasOwn(resolved.points, id) ? resolved.points[id] : undefined
    if (!q || Math.hypot(q[0] - p.near[0], q[1] - p.near[1]) > PIN) {
      body.points[id] = { at: p.near }
      count++
    }
  }
  return count
}

/** The construction that traces `contours` (closed polylines in construction units). */
export function traceContours(
  input: readonly Contour[],
  options: TraceOptions,
  deadline = Infinity
): { body: GeoConstructionBody; stats: TraceStats } | null {
  const frame = frameOf(input)
  if (!frame) return null
  let contours = input
    .map((c) => {
      const w = new Float64Array(c.length)
      for (let i = 0; i < c.length; i += 2) {
        w[i] = (c[i] - frame.x0) * frame.k
        w[i + 1] = (c[i + 1] - frame.y0) * frame.k
      }
      return resample(w, 1)
    })
    .filter((c) => area(c) >= MIN_AREA)
  let tolerance = options.tolerance
  let detail: number | undefined
  let ground: number | undefined
  if (options.simplify) {
    const done = simplified(
      contours,
      { simplify: options.simplify, ground: options.ground },
      tolerance
    )
    contours = done.contours
    tolerance = done.tolerance
    detail = done.detail / frame.k
    ground = done.ground
  }
  if (contours.length === 0) return null
  const depth = contours.map(
    (c, i) => contours.filter((o, j) => j !== i && contains(o, c[0], c[1])).length
  )
  const body: GeoConstructionBody = { unit: 1, guides: {}, points: {}, shapes: [] }
  const deviations: number[] = []
  let truncated = false
  let first = 0
  const order = contours.map((_, i) => i).toSorted((a, b) => depth[a] - depth[b])
  for (const i of order) {
    const fit = refine(contours[i], corners(contours[i]), tolerance, deadline)
    truncated ||= fit.truncated
    for (const e of fit.errors) deviations.push(e / frame.k)
    addOutline(body, fit.prims, first, depth[i] % 2 === 0 ? 'add' : 'cut', ground)
    first += fit.prims.length
  }
  const pins = pinned(body)
  const out = unworked(body, frame)
  const box = shapesBox(resolve(out).shapes)
  out.unit = box ? Math.round(((box[2] - box[0]) / 40) * 1000) / 1000 || 1 : 1
  const guides = Object.values(out.guides)
  let sum = 0
  let max = 0
  for (const d of deviations) {
    sum += d
    max = Math.max(max, d)
  }
  return {
    body: out,
    stats: {
      outlines: out.shapes.length,
      arcs: guides.filter((g) => g.type === 'circle').length,
      lines: guides.filter((g) => g.type === 'line').length,
      pinned: pins,
      deviation: { mean: deviations.length > 0 ? sum / deviations.length : 0, max },
      ...(detail !== undefined && { detail }),
      truncated
    }
  }
}
