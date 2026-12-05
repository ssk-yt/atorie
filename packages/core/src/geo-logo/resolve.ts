import type {
  GeoConstructionBody,
  GeoGuide,
  GeoPathEntry,
  GeoPoint,
  GeoPosition,
  GeoShape,
  GeoTransform
} from '@open-pencil/scene-graph/geo-logo'

import { formatG } from './format'
import {
  MEET,
  distanceToGuide,
  filletCentres,
  intersect,
  nearest,
  offsetLine,
  pickTangent,
  tangentLines,
  type Guide
} from './intersect'

/*
 * Resolving a construction (fork, docs/04 §1.9): derived guides (offset, fillet, tangent, the
 * transformed guides of copies) and points become concrete geometry, lazily, so everything follows
 * when a base circle or line is edited; then each shape's outline becomes arcs and straight lines.
 * Ported from the prototype's `geom.py` (`Resolver`, `expand_copies`, `resolve`).
 */

type Direction = GeoPathEntry[2]

type ExpandedShape = Exclude<GeoShape, { copy: unknown }>

/** A construction with its copies expanded into shapes on transformed guides and points. */
interface Expanded {
  unit: number
  guides: Record<string, GeoGuide>
  points: Record<string, GeoPoint>
  shapes: ExpandedShape[]
}

interface PrimitiveBase {
  a: GeoPosition
  b: GeoPosition
  /** The guide the edge runs along, or null for a plain straight segment. */
  on: string | null
  /** The point the edge leaves from; null for the halves of a disc. */
  frm: string | null
  /** Unit tangents at the start and end. */
  t0: GeoPosition
  t1: GeoPosition
  /** Degrees the outline turns at the start of this edge, from the previous one. */
  turn: number
}

export interface LinePrimitive extends PrimitiveBase {
  type: 'line'
}

export interface ArcPrimitive extends PrimitiveBase {
  type: 'arc'
  c: GeoPosition
  r: number
  large: boolean
  /** Clockwise on screen. */
  sweep: boolean
  /** The angle swept, in radians. */
  delta: number
}

export type Primitive = LinePrimitive | ArcPrimitive

export interface ResolvedShape {
  id: string
  op: 'add' | 'cut'
  prims: Primitive[]
}

export interface Resolved {
  guides: Record<string, Guide>
  points: Record<string, GeoPosition>
  shapes: ResolvedShape[]
  /** What does not resolve, worded for the agent. */
  problems: string[]
  /** The point each copied point ultimately comes from. */
  origin: Record<string, string>
}

const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined

type PointFunction = (v: GeoPosition) => GeoPosition

class Resolver {
  readonly guides = new Map<string, Guide | null>()
  readonly points = new Map<string, GeoPosition | null>()
  readonly problems: string[] = []
  private readonly busy = new Set<string>()

  constructor(private readonly doc: Expanded) {}

  fail(message: string): null {
    if (!this.problems.includes(message)) this.problems.push(message)
    return null
  }

  guide(id: string): Guide | null {
    const cached = this.guides.get(id)
    if (cached !== undefined) return cached
    const raw = own(this.doc.guides, id)
    if (raw === undefined || this.busy.has(id)) return null
    this.busy.add(id)
    const out = this.resolveGuide(id, raw)
    this.guides.set(id, out)
    this.busy.delete(id)
    return out
  }

  private circleOrPoint(ref: string): { c: GeoPosition; r: number } | null {
    const g = this.guide(ref)
    if (g) return g.type === 'circle' ? { c: g.c, r: g.r } : null
    const p = this.point(ref)
    return p ? { c: [p[0], p[1]], r: 0 } : null
  }

  private resolveGuide(id: string, raw: GeoGuide): Guide | null {
    switch (raw.type) {
      case 'circle':
        return { type: 'circle', c: raw.c, r: raw.r }
      case 'line':
        return { type: 'line', p: raw.p, q: raw.q }
      case 'offset': {
        const g = this.guide(raw.g)
        if (!g) return this.fail(`guide ${id}: ${raw.g} is unresolved`)
        if (g.type === 'line') return offsetLine(g, raw.d)
        if (g.r + raw.d <= 0)
          return this.fail(`guide ${id}: offset ${formatG(raw.d)} collapses ${raw.g}`)
        return { type: 'circle', c: g.c, r: g.r + raw.d }
      }
      case 'fillet':
        return this.fillet(id, raw)
      case 'tangent':
        return this.tangent(id, raw)
      case 'xf': {
        const f = this.transform(raw.xf, `guide ${id}`)
        if (!f) return null
        const g = this.guide(raw.src)
        if (!g) return this.fail(`guide ${id}: ${raw.src} is unresolved`)
        if (g.type === 'circle') return { type: 'circle', c: f(g.c), r: g.r }
        return { type: 'line', p: f(g.p), q: f(g.q) }
      }
      default:
        return this.fail(`guide ${id}: unknown type`)
    }
  }

  private fillet(id: string, raw: GeoGuide & { type: 'fillet' }): Guide | null {
    const g1 = this.guide(raw.g1)
    const g2 = this.guide(raw.g2)
    if (!g1 || !g2) return this.fail(`guide ${id}: ${g1 ? raw.g2 : raw.g1} is unresolved`)
    const centres = filletCentres(g1, g2, raw.r)
    if (centres.length === 0)
      return this.fail(
        `guide ${id}: no circle of radius ${formatG(raw.r)} is tangent to both ${raw.g1} and ${raw.g2}`
      )
    const c = nearest(centres, raw.near)
    return { type: 'circle', c: [c[0], c[1]], r: raw.r }
  }

  private tangent(id: string, raw: GeoGuide & { type: 'tangent' }): Guide | null {
    const a = this.circleOrPoint(raw.g1)
    const b = this.circleOrPoint(raw.g2)
    if (!a || !b)
      return this.fail(
        `guide ${id}: needs two circles or points, and ${a ? raw.g2 : raw.g1} is not one`
      )
    const tangents = tangentLines(a.c, a.r, b.c, b.r)
    if (tangents.length === 0)
      return this.fail(`guide ${id}: ${raw.g1} and ${raw.g2} have no common tangent`)
    const [t1, t2] = pickTangent(tangents, a.r, raw.near)
    return { type: 'line', p: [t1[0], t1[1]], q: [t2[0], t2[1]], touch: [t1, t2] }
  }

  /** Mirror about a line guide, rotate about a point or position, or move. */
  private transform(spec: GeoTransform, who: string): PointFunction | null {
    if (spec.kind === 'mirror') {
      const axis = this.guide(spec.about)
      if (axis?.type !== 'line')
        return this.fail(`${who}: mirror axis ${spec.about} is not a resolved line`)
      const [px, py] = axis.p
      const [qx, qy] = axis.q
      const dx = qx - px
      const dy = qy - py
      const n2 = dx * dx + dy * dy
      return (v) => {
        const t = ((v[0] - px) * dx + (v[1] - py) * dy) / n2
        const fx = px + t * dx
        const fy = py + t * dy
        return [2 * fx - v[0], 2 * fy - v[1]]
      }
    }
    if (spec.kind === 'translate') {
      const [dx, dy] = spec.d
      return (v) => [v[0] + dx, v[1] + dy]
    }
    const c = spec.c ?? this.point(spec.about ?? '')
    if (!c) return this.fail(`${who}: rotation centre ${spec.about ?? 'None'} is unresolved`)
    const a = (spec.deg * Math.PI) / 180
    const ca = Math.cos(a)
    const sa = Math.sin(a)
    return (v) => {
      const x = v[0] - c[0]
      const y = v[1] - c[1]
      return [c[0] + x * ca - y * sa, c[1] + x * sa + y * ca]
    }
  }

  point(id: string): GeoPosition | null {
    const cached = this.points.get(id)
    if (cached !== undefined) return cached
    const raw = own(this.doc.points, id)
    const key = `pt:${id}`
    if (raw === undefined || this.busy.has(key)) return null
    this.busy.add(key)
    const out = this.resolvePoint(id, raw)
    this.points.set(id, out)
    this.busy.delete(key)
    return out
  }

  private resolvePoint(id: string, p: GeoPoint): GeoPosition | null {
    if ('at' in p) return [p.at[0], p.at[1]]
    if ('xf' in p) {
      const f = this.transform(p.xf, `point ${id}`)
      if (!f) return null
      const q = this.point(p.src)
      if (!q) return this.fail(`point ${id}: ${p.src} is unresolved`)
      return f(q)
    }
    if ('on' in p) {
      const g = this.guide(p.on)
      if (!g) return this.fail(`point ${id}: guide ${p.on} is unresolved`)
      const [x, y] = p.near
      if (g.type === 'circle') {
        const d = Math.hypot(x - g.c[0], y - g.c[1]) || 1
        return [g.c[0] + ((x - g.c[0]) / d) * g.r, g.c[1] + ((y - g.c[1]) / d) * g.r]
      }
      const [px, py] = g.p
      const [qx, qy] = g.q
      const l2 = (qx - px) ** 2 + (qy - py) ** 2
      const t = ((x - px) * (qx - px) + (y - py) * (qy - py)) / l2
      return [px + t * (qx - px), py + t * (qy - py)]
    }
    const ga = this.guide(p.a)
    const gb = this.guide(p.b)
    if (!ga || !gb)
      return this.fail(`point ${id}: guide ${ga ? p.b : p.a} is missing or unresolved`)
    const { points, gap } = intersect(ga, gb)
    if (points.length === 0)
      return this.fail(`point ${id}: ${p.a} and ${p.b} never meet (parallel or concentric)`)
    if (gap > MEET * Math.max(1, this.doc.unit))
      this.fail(
        `point ${id}: ${p.a} and ${p.b} do not touch (gap ${formatG(gap, 3)}); using the closest-approach point`
      )
    return nearest(points, p.near)
  }
}

/**
 * Copies become concrete shapes on transformed guides and points, made from the original's current
 * path, so copies follow path edits as well as geometry edits.
 */
function expandCopies(doc: GeoConstructionBody): { doc: Expanded; problems: string[] } {
  const guides: Record<string, GeoGuide> = { ...doc.guides }
  const points: Record<string, GeoPoint> = { ...doc.points }
  const shapes: ExpandedShape[] = []
  const problems: string[] = []
  const done = new Map<string, ExpandedShape>()
  for (const shape of doc.shapes) {
    if (!('copy' in shape)) {
      shapes.push(shape)
      done.set(shape.id, shape)
      continue
    }
    const { copy } = shape
    const src = done.get(copy.of)
    if (!src) {
      problems.push(
        `shape ${shape.id}: it copies ${copy.of}, which does not exist (or is painted later)`
      )
      continue
    }
    const { suffix, xf } = copy
    const guideOf = (g: string) => {
      if (!Object.hasOwn(guides, g + suffix)) guides[g + suffix] = { type: 'xf', src: g, xf }
      return g + suffix
    }
    const pointOf = (p: string) => {
      if (!Object.hasOwn(points, p + suffix)) points[p + suffix] = { src: p, xf }
      return p + suffix
    }
    const flipped = (d: Direction): Direction =>
      copy.flip && d !== null ? (d === 'cw' ? 'ccw' : 'cw') : d
    const made: ExpandedShape =
      'circle' in src
        ? { id: shape.id, op: shape.op, circle: guideOf(src.circle) }
        : {
            id: shape.id,
            op: shape.op,
            path: src.path.map(([p, g, d]): GeoPathEntry => [
              pointOf(p),
              g === null ? null : guideOf(g),
              flipped(d)
            ])
          }
    shapes.push(made)
    done.set(shape.id, made)
  }
  return { doc: { unit: doc.unit, guides, points, shapes }, problems }
}

const unitTangent = (sweep: boolean, angle: number): GeoPosition => {
  const s = sweep ? 1 : -1
  return [-s * Math.sin(angle), s * Math.cos(angle)]
}

function discPrimitives(id: string, g: Guide & { type: 'circle' }): Primitive[] {
  const [cx, cy] = g.c
  const a: GeoPosition = [cx + g.r, cy]
  const b: GeoPosition = [cx - g.r, cy]
  return [
    [a, b, 0, Math.PI],
    [b, a, Math.PI, 0]
  ].map(([start, end, ta, tb]) => ({
    type: 'arc' as const,
    a: start as GeoPosition,
    b: end as GeoPosition,
    c: [cx, cy] as GeoPosition,
    r: g.r,
    large: false,
    sweep: true,
    on: id,
    frm: null,
    delta: Math.PI,
    t0: unitTangent(true, ta as number),
    t1: unitTangent(true, tb as number),
    turn: 0
  }))
}

function edgePrimitive(
  a: GeoPosition,
  b: GeoPosition,
  g: Guide | null,
  gid: string | null,
  pid: string,
  direction: Direction
): Primitive {
  if (!g || g.type === 'line') {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    const t: GeoPosition = [(b[0] - a[0]) / length, (b[1] - a[1]) / length]
    return { type: 'line', a, b, on: gid, frm: pid, t0: t, t1: t, turn: 0 }
  }
  const [cx, cy] = g.c
  const ta = Math.atan2(a[1] - cy, a[0] - cx)
  const tb = Math.atan2(b[1] - cy, b[0] - cx)
  const cwDelta = pyMod(tb - ta, 2 * Math.PI)
  const cw = (direction ?? (cwDelta <= Math.PI ? 'cw' : 'ccw')) === 'cw'
  const delta = cw ? cwDelta : pyMod(2 * Math.PI - cwDelta, 2 * Math.PI)
  return {
    type: 'arc',
    a,
    b,
    c: [cx, cy],
    r: g.r,
    large: delta > Math.PI,
    sweep: cw,
    on: gid,
    frm: pid,
    delta,
    t0: unitTangent(cw, ta),
    t1: unitTangent(cw, tb),
    turn: 0
  }
}

/** Python's `%`: the result takes the divisor's sign. */
export function pyMod(a: number, n: number): number {
  return ((a % n) + n) % n
}

function pathPrimitives(
  shape: ExpandedShape & { path: GeoPathEntry[] },
  guides: Record<string, Guide>,
  points: Record<string, GeoPosition>,
  unit: number,
  problems: string[]
): Primitive[] | null {
  const { path } = shape
  const prims: Primitive[] = []
  for (const [i, [pid, gid, direction]] of path.entries()) {
    const nid = path[(i + 1) % path.length][0]
    const a = own(points, pid)
    const b = own(points, nid)
    const g = gid === null ? null : own(guides, gid)
    if (!a || !b || g === undefined) {
      problems.push(`shape ${shape.id}: edge ${pid}->${nid} refers to something unresolved`)
      return null
    }
    if (g) {
      for (const [name, q] of [
        [pid, a],
        [nid, b]
      ] as const) {
        const off = distanceToGuide(g, q)
        if (off > 0.02 * unit)
          problems.push(
            `shape ${shape.id}: point ${name} is not on ${gid} (off by ${formatG(off, 3)})`
          )
      }
    }
    prims.push(edgePrimitive(a, b, g, gid, pid, direction))
  }
  for (const [i, p] of prims.entries()) {
    const u = prims.at(i - 1)?.t1 ?? p.t0
    const v = p.t0
    p.turn = (Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]) * 180) / Math.PI
  }
  return prims
}

/** A construction resolved into concrete guides, points, and outlines of arcs and lines. */
export function resolve(construction: GeoConstructionBody): Resolved {
  const { doc, problems: copyProblems } = expandCopies(construction)
  const rs = new Resolver(doc)
  for (const problem of copyProblems) rs.problems.push(problem)
  const guides: Record<string, Guide> = {}
  for (const id of Object.keys(doc.guides)) {
    const g = rs.guide(id)
    if (g) guides[id] = g
  }
  const points: Record<string, GeoPosition> = {}
  for (const id of Object.keys(doc.points)) {
    const p = rs.point(id)
    if (p) points[id] = p
  }
  const { problems } = rs
  const shapes: ResolvedShape[] = []
  for (const shape of doc.shapes) {
    if ('circle' in shape) {
      const g = own(guides, shape.circle)
      if (g?.type !== 'circle') {
        problems.push(`shape ${shape.id}: ${shape.circle} is not a circle guide`)
        continue
      }
      shapes.push({ id: shape.id, op: shape.op, prims: discPrimitives(shape.circle, g) })
      continue
    }
    const prims = pathPrimitives(shape, guides, points, doc.unit, problems)
    if (prims) shapes.push({ id: shape.id, op: shape.op, prims })
  }
  const origin: Record<string, string> = {}
  for (const id of Object.keys(points)) {
    let o = id
    const seen = new Set<string>()
    for (;;) {
      const raw = own(doc.points, o)
      if (!raw || !('src' in raw) || seen.has(o)) break
      seen.add(o)
      o = raw.src
    }
    origin[id] = o
  }
  return { guides, points, shapes, problems, origin }
}

export function primitiveLength(p: Primitive): number {
  if (p.type === 'line') return Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1])
  return p.r * p.delta
}

export type Box = [number, number, number, number]

export function primitiveBox(p: Primitive): Box {
  const box: Box = [
    Math.min(p.a[0], p.b[0]),
    Math.min(p.a[1], p.b[1]),
    Math.max(p.a[0], p.b[0]),
    Math.max(p.a[1], p.b[1])
  ]
  if (p.type === 'arc') {
    const [cx, cy] = p.c
    const ta = Math.atan2(p.a[1] - cy, p.a[0] - cx)
    for (let k = 0; k < 4; k++) {
      const angle = (k * Math.PI) / 2
      const off = p.sweep ? pyMod(angle - ta, 2 * Math.PI) : pyMod(ta - angle, 2 * Math.PI)
      if (off > p.delta) continue
      const x = cx + p.r * Math.cos(angle)
      const y = cy + p.r * Math.sin(angle)
      box[0] = Math.min(box[0], x)
      box[1] = Math.min(box[1], y)
      box[2] = Math.max(box[2], x)
      box[3] = Math.max(box[3], y)
    }
  }
  return box
}

/** The box around every outline, or null when there are none. */
export function shapesBox(shapes: readonly ResolvedShape[]): Box | null {
  let box: Box | null = null
  for (const shape of shapes) {
    for (const p of shape.prims) {
      const b = primitiveBox(p)
      box = box
        ? [
            Math.min(box[0], b[0]),
            Math.min(box[1], b[1]),
            Math.max(box[2], b[2]),
            Math.max(box[3], b[3])
          ]
        : b
    }
  }
  return box
}
