import { pointCount, type Contour } from './contour'
import { segment } from './segment'
import { solveLeastSquares, type Problem } from './solve'

/*
 * Fitting one outline with arcs and straight lines (fork, docs/03 §1.6), ported from the
 * prototype's `arcfit.py` (`refine`). Each smooth stretch between corners is split into the fewest
 * pieces; then the joints and each piece's bulge are fitted to the outline together, first freely
 * (a joint that still turns sharply is a corner), then with the smooth joints drawn ever tighter
 * to tangent.
 */

/** After the free fit, a joint turning more than this stays a corner. */
const SOFT_CORNER_DEG = 12
/** An arc flatter than this, in working pixels, is a straight line. */
const LINE_SAG = 0.25
const TANGENT_WEIGHTS = [10, 100, 1000, 10_000]
/** How strongly the joints keep near where the split put them. */
const ANCHOR = 0.05
/**
 * How strongly a corner found on the outline keeps to it: where two nearly parallel sides meet at
 * a sharp tip, nothing else holds the joint, and their extensions would overshoot or fall short.
 */
const CORNER_ANCHOR = 1

export interface TracedPrimitive {
  type: 'arc' | 'line'
  a: [number, number]
  b: [number, number]
  /** The joint at its start is a corner. */
  corner: boolean
  c?: [number, number]
  r?: number
  large?: boolean
  /** Clockwise on screen. */
  sweep?: boolean
}

interface Piece {
  /** The piece runs from joint `k` to joint `k + 1`. */
  first: boolean
  /** The outline's points it is fitted to, x then y. */
  pts: Float64Array
}

/** An arc from A to B leaving the chord by −alpha at A: its start and end tangents and curvature. */
function arcGeometry(ax: number, ay: number, bx: number, by: number, alpha: number) {
  const dx = bx - ax
  const dy = by - ay
  const length = Math.max(Math.hypot(dx, dy), 1e-9)
  const ux = dx / length
  const uy = dy / length
  const c = Math.cos(alpha)
  const s = Math.sin(alpha)
  return {
    t0x: ux * c + uy * s,
    t0y: -ux * s + uy * c,
    t1x: ux * c - uy * s,
    t1y: ux * s + uy * c,
    kappa: (2 * s) / length
  }
}

/**
 * The signed distance of (px, py) from the circle through A with tangent t and curvature kappa;
 * stable as kappa goes to 0, where it is the distance from a line.
 */
function arcDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  tx: number,
  ty: number,
  kappa: number
) {
  const ux = px - ax
  const uy = py - ay
  const g = kappa * (ux * ux + uy * uy) - 2 * (ux * -ty + uy * tx)
  return g / (1 + Math.sqrt(Math.max(1 + kappa * g, 0)))
}

/** The pieces of each smooth stretch, the joints between them, and each piece's first bulge. */
function split(c: Contour, cornerIds: readonly number[], tolerance: number) {
  const n = pointCount(c)
  const joints: number[] = []
  const pieces: Piece[] = []
  const bulges: number[] = []
  const at = (i: number) => [c[2 * i], c[2 * i + 1]] as const
  for (const [s, i0] of cornerIds.entries()) {
    const i1 = cornerIds[(s + 1) % cornerIds.length]
    const end = i1 > i0 ? i1 : i1 + n
    const ids = Int32Array.from({ length: end - i0 + 1 }, (_, k) => (i0 + k) % n)
    const breaks = segment({ c, ids }, tolerance)
    const m = breaks.length - 1
    for (const b of breaks.slice(0, -1)) {
      const [x, y] = at(ids[b])
      joints.push(x, y)
    }
    for (let k = 0; k < m; k++) {
      const lo = breaks[k]
      const hi = breaks[k + 1]
      // Leave out the samples nearest a corner, which round it.
      const trim = hi - lo > 8 ? 2 : 0
      const a = lo + (k === 0 ? trim : 0)
      const b = hi - (k === m - 1 ? trim : 0)
      const pts = new Float64Array(2 * (b - a + 1))
      for (let q = a; q <= b; q++) {
        pts[2 * (q - a)] = c[2 * ids[q]]
        pts[2 * (q - a) + 1] = c[2 * ids[q] + 1]
      }
      pieces.push({ first: k === 0, pts })
      const [lx, ly] = at(ids[lo])
      const [hx, hy] = at(ids[hi])
      const [wx, wy] = at(ids[(lo + hi) >> 1])
      const dx = hx - lx
      const dy = hy - ly
      const length = Math.max(Math.hypot(dx, dy), 1e-9)
      const sag = -(dx * (wy - ly) - dy * (wx - lx)) / length
      bulges.push(2 * Math.atan((2 * sag) / length))
    }
  }
  return { joints, pieces, bulges }
}

/** The fitted outline, how far each sample strays from it, and whether time ran out. */
export function refine(
  c: Contour,
  cornerIds: readonly number[],
  tolerance: number,
  deadline = Infinity
): { prims: TracedPrimitive[]; errors: Float64Array; truncated: boolean } {
  const { joints, pieces, bulges } = split(c, cornerIds, tolerance)
  const m = pieces.length
  // Unknowns, per joint k: x, y, and the bulge of the piece leaving it.
  const x0 = new Float64Array(3 * m)
  for (let k = 0; k < m; k++) {
    x0[3 * k] = joints[2 * k]
    x0[3 * k + 1] = joints[2 * k + 1]
    x0[3 * k + 2] = bulges[k]
  }
  const geometry = (x: Float64Array, k: number) => {
    const j = (k + 1) % m
    return arcGeometry(x[3 * k], x[3 * k + 1], x[3 * j], x[3 * j + 1], x[3 * k + 2])
  }
  /** The sine of the turn at the joint after piece k. */
  const kink = (x: Float64Array, k: number) => {
    const g = geometry(x, k)
    const h = geometry(x, (k + 1) % m)
    return g.t1x * h.t0y - g.t1y * h.t0x
  }
  const smooth = () =>
    Array.from({ length: m }, (_, k) => k).filter((k) => !pieces[(k + 1) % m].first)
  const anchors = pieces.map((p) => (p.first ? CORNER_ANCHOR : ANCHOR))
  const problem = (weight: number, joints: readonly number[]): Problem => ({
    size: 3 * m,
    blocks: m,
    groups: [
      ...pieces.map((piece, k) => ({
        blocks: [k, (k + 1) % m],
        count: piece.pts.length / 2,
        residuals: (x: Float64Array, out: Float64Array, offset: number) => {
          const g = geometry(x, k)
          const ax = x[3 * k]
          const ay = x[3 * k + 1]
          for (let i = 0; i < piece.pts.length / 2; i++)
            out[offset + i] = arcDistance(
              piece.pts[2 * i],
              piece.pts[2 * i + 1],
              ax,
              ay,
              g.t0x,
              g.t0y,
              g.kappa
            )
        }
      })),
      ...joints.map((k) => ({
        blocks: [k, (k + 1) % m, (k + 2) % m],
        count: 1,
        residuals: (x: Float64Array, out: Float64Array, offset: number) => {
          out[offset] = weight * kink(x, k)
        }
      })),
      ...Array.from({ length: m }, (_, k) => ({
        blocks: [k],
        count: 2,
        residuals: (x: Float64Array, out: Float64Array, offset: number) => {
          out[offset] = anchors[k] * (x[3 * k] - x0[3 * k])
          out[offset + 1] = anchors[k] * (x[3 * k + 1] - x0[3 * k + 1])
        }
      }))
    ]
  })
  let truncated = false
  let x = solveLeastSquares(problem(0, []), x0, deadline)
  if (x.truncated) truncated = true
  // Joints that still turn sharply after the free fit are corners, and stay so.
  for (const k of smooth()) {
    const deg = (Math.asin(Math.max(-1, Math.min(1, kink(x.x, k)))) * 180) / Math.PI
    if (Math.abs(deg) >= SOFT_CORNER_DEG) pieces[(k + 1) % m].first = true
  }
  const tangent = smooth()
  for (const weight of TANGENT_WEIGHTS) {
    if (truncated) break
    x = solveLeastSquares(problem(weight, tangent), x.x, deadline)
    if (x.truncated) truncated = true
  }
  return {
    prims: primitives(x.x, pieces, geometry),
    errors: errors(x.x, pieces, geometry),
    truncated
  }
}

type Geometry = (x: Float64Array, k: number) => ReturnType<typeof arcGeometry>

function errors(x: Float64Array, pieces: readonly Piece[], geometry: Geometry): Float64Array {
  const out: number[] = []
  for (const [k, piece] of pieces.entries()) {
    const g = geometry(x, k)
    for (let i = 0; i < piece.pts.length / 2; i++)
      out.push(
        Math.abs(
          arcDistance(
            piece.pts[2 * i],
            piece.pts[2 * i + 1],
            x[3 * k],
            x[3 * k + 1],
            g.t0x,
            g.t0y,
            g.kappa
          )
        )
      )
  }
  return Float64Array.from(out)
}

function primitives(
  x: Float64Array,
  pieces: readonly Piece[],
  geometry: Geometry
): TracedPrimitive[] {
  const m = pieces.length
  return pieces.map((piece, k) => {
    const j = (k + 1) % m
    const a: [number, number] = [x[3 * k], x[3 * k + 1]]
    const b: [number, number] = [x[3 * j], x[3 * j + 1]]
    const alpha = x[3 * k + 2]
    const g = geometry(x, k)
    const chord = Math.hypot(b[0] - a[0], b[1] - a[1])
    // An arc much longer than the stretch it was fitted to has gone the long way round its circle
    // and would draw a stray disc: it stays the straight chord. A round knob on a thin stalk,
    // nearly a full circle, passes.
    const travelled = piece.pts.length / 2 + 4
    const arcLength = (2 * Math.abs(alpha)) / Math.max(Math.abs(g.kappa), 1e-12)
    if (Math.abs((chord / 2) * Math.tan(alpha / 2)) < LINE_SAG || arcLength > 2 * travelled)
      return { type: 'line', a, b, corner: piece.first }
    return {
      type: 'arc',
      a,
      b,
      corner: piece.first,
      r: 1 / Math.abs(g.kappa),
      c: [a[0] - g.t0y / g.kappa, a[1] + g.t0x / g.kappa],
      large: Math.abs(alpha) > Math.PI / 2,
      sweep: g.kappa > 0
    }
  })
}
