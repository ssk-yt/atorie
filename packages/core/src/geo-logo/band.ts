/*
 * `geo_band` (fork, docs/03 §1.6): a band of constant width along an open curve, tapering to a
 * point at either end if asked, as closed path data, for the white gaps of a sketch. Ported from
 * the prototype's `band.py`, which fitted each edge with one cubic per input segment, so a band
 * tapering at both ends of one curve was always a lens. Here each edge breaks where a taper starts
 * and wherever one cubic strays from the true offset, so a long band keeps its width and narrows
 * only at its ends.
 */

export const BAND_TAPERS = ['none', 'start', 'end', 'both'] as const
export const BAND_SIDES = ['center', 'left', 'right'] as const

export interface BandOptions {
  width: number
  taper: (typeof BAND_TAPERS)[number]
  /** center: the band straddles the curve; left/right: the curve is its edge, the band to that side. */
  side: (typeof BAND_SIDES)[number]
  /** The share of the curve's length over which an end narrows, 0–1; 0 does not narrow. */
  taperLength: number
}

type Point = [number, number]
type Cubic = [Point, Point, Point, Point]

export class BandError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BandError'
  }
}

const TOKEN = /[A-Za-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g

/** The curve's segments, each line as an equivalent cubic. */
export function parseBandPath(d: string): Cubic[] {
  const tokens = d.match(TOKEN) ?? []
  const segments: Cubic[] = []
  let current: Point | null = null
  let command = ''
  let i = 0
  const take = (n: number): number[] => {
    const values = tokens.slice(i, i + n).map(Number)
    if (values.length < n || values.some((value) => !Number.isFinite(value)))
      throw new BandError(`${command} needs ${n} numbers`)
    i += n
    return values
  }
  while (i < tokens.length) {
    if (/[A-Za-z]/.test(tokens[i])) {
      command = tokens[i++]
      if (!'MCL'.includes(command)) throw new BandError('only absolute M, C and L are supported')
      if (command === 'M' && current) throw new BandError('the path must be one open curve: one M')
      continue
    }
    if (command === 'M') {
      const [x, y] = take(2)
      current = [x, y]
      command = 'L'
      continue
    }
    if (!current) throw new BandError('the path must start with M')
    const a: Point = current
    if (command === 'L') {
      const [x, y] = take(2)
      const b: Point = [x, y]
      const third = (t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
      segments.push([a, third(1 / 3), third(2 / 3), b])
      current = b
    } else {
      const [x1, y1, x2, y2, x, y] = take(6)
      segments.push([a, [x1, y1], [x2, y2], [x, y]])
      current = [x, y]
    }
  }
  if (segments.length === 0) throw new BandError('the path has no segments')
  return segments
}

function at(c: Cubic, t: number): Point {
  const s = 1 - t
  const w = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t]
  return [
    w[0] * c[0][0] + w[1] * c[1][0] + w[2] * c[2][0] + w[3] * c[3][0],
    w[0] * c[0][1] + w[1] * c[1][1] + w[2] * c[2][1] + w[3] * c[3][1]
  ]
}

const unit = (v: Point): Point | null => {
  const n = Math.hypot(v[0], v[1])
  return n > 1e-12 ? [v[0] / n, v[1] / n] : null
}

/** The unit tangent, looking a little inward where the derivative vanishes at an end. */
function tangent(c: Cubic, t: number): Point {
  const s = 1 - t
  const d: Point = [
    3 * s * s * (c[1][0] - c[0][0]) +
      6 * s * t * (c[2][0] - c[1][0]) +
      3 * t * t * (c[3][0] - c[2][0]),
    3 * s * s * (c[1][1] - c[0][1]) +
      6 * s * t * (c[2][1] - c[1][1]) +
      3 * t * t * (c[3][1] - c[2][1])
  ]
  const u = unit(d)
  if (u) return u
  const a = at(c, Math.max(0, t - 1e-3))
  const b = at(c, Math.min(1, t + 1e-3))
  return unit([b[0] - a[0], b[1] - a[1]]) ?? [1, 0]
}

const SAMPLES = 64

/** Arc length along the curve, to place the tapers by length. */
class Lengths {
  readonly tables: Float64Array[]
  readonly starts: number[] = []
  readonly total: number

  constructor(readonly segments: readonly Cubic[]) {
    let total = 0
    this.tables = segments.map((c) => {
      const table = new Float64Array(SAMPLES + 1)
      let prev = c[0]
      for (let i = 1; i <= SAMPLES; i++) {
        const p = at(c, i / SAMPLES)
        table[i] = table[i - 1] + Math.hypot(p[0] - prev[0], p[1] - prev[1])
        prev = p
      }
      this.starts.push(total)
      total += table[SAMPLES]
      return table
    })
    this.total = total
  }

  /** The share of the whole length reached at `t` on segment `seg`. */
  share(seg: number, t: number): number {
    if (this.total <= 0) return t
    const table = this.tables[seg]
    const x = t * SAMPLES
    const i = Math.min(SAMPLES - 1, Math.floor(x))
    const length = table[i] + (table[i + 1] - table[i]) * (x - i)
    return (this.starts[seg] + length) / this.total
  }

  /** Where on segment `seg` the share `s` is reached, if it is inside the segment. */
  inverse(seg: number, s: number): number | null {
    const table = this.tables[seg]
    const target = s * this.total - this.starts[seg]
    if (target <= 1e-9 || target >= table[SAMPLES] - 1e-9) return null
    for (let i = 1; i <= SAMPLES; i++) {
      if (table[i] < target) continue
      const span = table[i] - table[i - 1]
      return (i - 1 + (span > 0 ? (target - table[i - 1]) / span : 0)) / SAMPLES
    }
    return null
  }
}

/** The band's width where the share `s` of the curve's length is reached. */
function widthAt(s: number, options: BandOptions): number {
  let w = options.width
  const tl = options.taperLength
  if (tl <= 0) return w
  const ease = (x: number) => Math.sin((Math.min(1, Math.max(0, x)) * Math.PI) / 2)
  if (options.taper === 'start' || options.taper === 'both') w *= ease(s / tl)
  if (options.taper === 'end' || options.taper === 'both') w *= ease((1 - s) / tl)
  return w
}

interface Edge {
  /** How far out the edge lies, as a share of the width: + to the left on screen. */
  share: number
  lengths: Lengths
  options: BandOptions
}

function edgePoint(edge: Edge, seg: number, t: number): Point {
  const c = edge.lengths.segments[seg]
  const p = at(c, t)
  const [tx, ty] = tangent(c, t)
  const w = widthAt(edge.lengths.share(seg, t), edge.options) * edge.share
  // On screen (y down) the left of the direction of travel is (ty, -tx).
  return [p[0] + ty * w, p[1] - tx * w]
}

function edgeTangent(edge: Edge, seg: number, t: number): Point {
  const h = 1e-4
  const a = edgePoint(edge, seg, Math.max(0, t - h))
  const b = edgePoint(edge, seg, Math.min(1, t + h))
  return unit([b[0] - a[0], b[1] - a[1]]) ?? tangent(edge.lengths.segments[seg], t)
}

const FIT_SAMPLES = 24
const MAX_DEPTH = 8

/** The least-squares cubic through the ends of `pts` leaving and arriving along `t0` and `t1`. */
function fitCubic(pts: readonly Point[], t0: Point, t1: Point): Cubic {
  const first = pts[0]
  const last = pts[pts.length - 1]
  const d = [0]
  for (let i = 1; i < pts.length; i++)
    d.push(d[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]))
  const length = d[d.length - 1]
  if (length < 1e-9) return [first, first, last, last]
  let c00 = 0
  let c01 = 0
  let c11 = 0
  let x0 = 0
  let x1 = 0
  for (const [i, p] of pts.entries()) {
    const u = d[i] / length
    const s = 1 - u
    const b1 = 3 * s * s * u
    const b2 = 3 * s * u * u
    const rest = [
      p[0] - (s * s * s + b1) * first[0] - (b2 + u * u * u) * last[0],
      p[1] - (s * s * s + b1) * first[1] - (b2 + u * u * u) * last[1]
    ]
    const a0 = [b1 * t0[0], b1 * t0[1]]
    const a1 = [b2 * t1[0], b2 * t1[1]]
    c00 += a0[0] * a0[0] + a0[1] * a0[1]
    c01 += a0[0] * a1[0] + a0[1] * a1[1]
    c11 += a1[0] * a1[0] + a1[1] * a1[1]
    x0 += a0[0] * rest[0] + a0[1] * rest[1]
    x1 += a1[0] * rest[0] + a1[1] * rest[1]
  }
  const det = c00 * c11 - c01 * c01
  let k0 = Math.abs(det) > 1e-12 ? (x0 * c11 - x1 * c01) / det : length / 3
  let k1 = Math.abs(det) > 1e-12 ? (c00 * x1 - c01 * x0) / det : -length / 3
  if (!(k0 > 0.02 * length)) k0 = length / 3
  if (!(k1 < -0.02 * length)) k1 = -length / 3
  return [
    first,
    [first[0] + k0 * t0[0], first[1] + k0 * t0[1]],
    [last[0] + k1 * t1[0], last[1] + k1 * t1[1]],
    last
  ]
}

function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const l2 = dx * dx + dy * dy
  const t = l2 > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
}

/** One edge over [ta, tb] of a segment, split until each cubic is within `tolerance`. */
function fitEdge(
  edge: Edge,
  seg: number,
  ta: number,
  tb: number,
  tolerance: number,
  depth = 0
): Cubic[] {
  const pts = Array.from({ length: FIT_SAMPLES }, (_, i) =>
    edgePoint(edge, seg, ta + ((tb - ta) * i) / (FIT_SAMPLES - 1))
  )
  const cubic = fitCubic(pts, edgeTangent(edge, seg, ta), edgeTangent(edge, seg, tb))
  if (depth >= MAX_DEPTH) return [cubic]
  const steps = 4 * FIT_SAMPLES
  const fitted = Array.from({ length: steps + 1 }, (_, j) => at(cubic, j / steps))
  let worst = 0
  for (let i = 0; i <= steps && worst <= tolerance; i++) {
    const p = edgePoint(edge, seg, ta + ((tb - ta) * i) / steps)
    let best = Infinity
    for (let j = 1; j <= steps; j++)
      best = Math.min(best, segmentDistance(p, fitted[j - 1], fitted[j]))
    worst = Math.max(worst, best)
  }
  if (worst <= tolerance) return [cubic]
  const mid = (ta + tb) / 2
  return [
    ...fitEdge(edge, seg, ta, mid, tolerance, depth + 1),
    ...fitEdge(edge, seg, mid, tb, tolerance, depth + 1)
  ]
}

/** Where each segment breaks: its ends, and where a taper starts or ends inside it. */
function breaks(lengths: Lengths, options: BandOptions): number[][] {
  const at: number[] = []
  const tl = options.taperLength
  if (tl > 0 && tl < 1) {
    if (options.taper === 'start' || options.taper === 'both') at.push(tl)
    if (options.taper === 'end' || options.taper === 'both') at.push(1 - tl)
  }
  return lengths.segments.map((_, seg) => {
    const inside = at.map((s) => lengths.inverse(seg, s)).filter((t) => t !== null)
    return [0, ...inside.toSorted((a, b) => a - b), 1]
  })
}

const n = (value: number) => {
  const text = value.toFixed(3).replace(/\.?0+$/, '')
  return text === '-0' ? '0' : text
}
const pair = (p: Point) => `${n(p[0])} ${n(p[1])}`

/** The band as closed path data of cubics, and how many cubics its two edges took. */
export function bandPath(d: string, options: BandOptions): { d: string; pieces: number } {
  const lengths = new Lengths(parseBandPath(d))
  const [lo, hi] = { center: [-0.5, 0.5], left: [0, 1], right: [-1, 0] }[options.side]
  const tolerance = Math.max(1e-6, 0.02 * options.width)
  const cuts = breaks(lengths, options)
  const edge = (share: number) => {
    const e: Edge = { share, lengths, options }
    return cuts.flatMap((ts, seg) =>
      ts.slice(1).flatMap((tb, i) => fitEdge(e, seg, ts[i], tb, tolerance))
    )
  }
  const a = edge(hi)
  const b = edge(lo)
  const parts = [`M${pair(a[0][0])}`]
  for (const c of a) parts.push(`C${pair(c[1])} ${pair(c[2])} ${pair(c[3])}`)
  parts.push(`L${pair(b[b.length - 1][3])}`)
  for (const c of b.toReversed()) parts.push(`C${pair(c[2])} ${pair(c[1])} ${pair(c[0])}`)
  return { d: `${parts.join('')}Z`, pieces: a.length + b.length }
}
