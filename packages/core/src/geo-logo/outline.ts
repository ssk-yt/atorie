import type { GeoPosition } from '@open-pencil/scene-graph/geo-logo'

import type { Primitive, ResolvedShape } from './resolve'

/*
 * Outlines as path data (fork, docs/04 §1.9). Consecutive shapes with the same op become one path
 * whose subpaths all wind the same way, so under the nonzero rule they are a true union with no
 * antialiasing seam where they abut (the prototype's `draw.py` `_runs`).
 */

export type PointMap = (p: GeoPosition) => GeoPosition

const identity: PointMap = (p) => p

/** The signed area of an outline, sampling arcs, as the prototype measures it. */
function signedArea(prims: readonly Primitive[]): number {
  const pts: GeoPosition[] = []
  for (const p of prims) {
    if (p.type === 'line') {
      pts.push(p.a)
      continue
    }
    const [cx, cy] = p.c
    const ta = Math.atan2(p.a[1] - cy, p.a[0] - cx)
    const delta = p.delta * (p.sweep ? 1 : -1)
    for (let i = 0; i < 8; i++) {
      const t = ta + (delta * i) / 8
      pts.push([cx + p.r * Math.cos(t), cy + p.r * Math.sin(t)])
    }
  }
  let sum = 0
  for (let i = 0; i < pts.length; i++) {
    const prev = pts.at(i - 1) ?? pts[i]
    sum += pts[i][0] * prev[1] - prev[0] * pts[i][1]
  }
  return 0.5 * sum
}

function reversed(prims: readonly Primitive[]): Primitive[] {
  return prims
    .toReversed()
    .map((p) =>
      p.type === 'arc' ? { ...p, a: p.b, b: p.a, sweep: !p.sweep } : { ...p, a: p.b, b: p.a }
    )
}

export interface Run {
  op: 'add' | 'cut'
  ids: string[]
  outlines: Primitive[][]
}

/** Consecutive shapes of one op, each outline turned to wind the same way. */
export function runs(shapes: readonly ResolvedShape[]): Run[] {
  const out: Run[] = []
  for (const shape of shapes) {
    if (shape.prims.length === 0) continue
    const prims = signedArea(shape.prims) < 0 ? reversed(shape.prims) : shape.prims
    const last = out.at(-1)
    if (last?.op === shape.op) {
      last.ids.push(shape.id)
      last.outlines.push(prims)
    } else {
      out.push({ op: shape.op, ids: [shape.id], outlines: [prims] })
    }
  }
  return out
}

const n = (value: number, digits: number) => {
  const text = value.toFixed(digits).replace(/\.?0+$/, '')
  return text === '-0' ? '0' : text
}

const pair = (p: GeoPosition, digits: number) => `${n(p[0], digits)} ${n(p[1], digits)}`

/** Exact path data: `M`, `L`, and `A` with the arcs' true radii, scaled by `k`. */
export function exactPathData(
  outlines: readonly Primitive[][],
  f: PointMap = identity,
  k = 1,
  digits = 4
): string {
  return outlines
    .map((prims) => {
      const d = [`M${pair(f(prims[0].a), digits)}`]
      for (const p of prims) {
        const b = pair(f(p.b), digits)
        if (p.type === 'line') d.push(`L${b}`)
        else {
          const r = n(p.r * k, digits)
          d.push(`A${r} ${r} 0 ${p.large ? 1 : 0} ${p.sweep ? 1 : 0} ${b}`)
        }
      }
      return `${d.join('')}Z`
    })
    .join('')
}

/**
 * Path data with every arc as cubic Béziers of at most 90°, whose error is under 0.03% of the
 * radius, for vector layers, which hold no arcs.
 */
export function cubicPathData(outlines: readonly Primitive[][], f: PointMap = identity): string {
  return outlines
    .map((prims) => {
      const d = [`M${pair(f(prims[0].a), 6)}`]
      for (const p of prims) {
        if (p.type === 'line') {
          d.push(`L${pair(f(p.b), 6)}`)
          continue
        }
        const [cx, cy] = p.c
        const start = Math.atan2(p.a[1] - cy, p.a[0] - cx)
        const sweep = p.delta * (p.sweep ? 1 : -1)
        const pieces = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9))
        const step = sweep / pieces
        const k = (4 / 3) * Math.tan(step / 4) * p.r
        for (let i = 0; i < pieces; i++) {
          const a0 = start + step * i
          const a1 = a0 + step
          const p0: GeoPosition = [cx + p.r * Math.cos(a0), cy + p.r * Math.sin(a0)]
          const p3: GeoPosition =
            i === pieces - 1 ? p.b : [cx + p.r * Math.cos(a1), cy + p.r * Math.sin(a1)]
          const c1: GeoPosition = [p0[0] - k * Math.sin(a0), p0[1] + k * Math.cos(a0)]
          const c2: GeoPosition = [
            cx + p.r * Math.cos(a1) + k * Math.sin(a1),
            cy + p.r * Math.sin(a1) - k * Math.cos(a1)
          ]
          d.push(`C${pair(f(c1), 6)} ${pair(f(c2), 6)} ${pair(f(p3), 6)}`)
        }
      }
      return `${d.join('')}Z`
    })
    .join('')
}
