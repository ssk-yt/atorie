import type { GeoPosition } from '@open-pencil/scene-graph/geo-logo'

/*
 * The geometry a construction resolves with (fork, docs/03 §1.6): where circles and lines meet,
 * and the circles and lines tangent to them. Ported from the prototype's `geom.py` with its
 * formulas and its order of solutions, so the same document resolves to the same coordinates.
 * Coordinates are SVG's: x to the right, y down.
 */

/** Guides closer than this count as touching. */
export const MEET = 1e-6

export interface Circle {
  type: 'circle'
  c: GeoPosition
  r: number
}

export interface Line {
  type: 'line'
  p: GeoPosition
  q: GeoPosition
  /** Where a tangent line touches what it is tangent to. */
  touch?: [GeoPosition, GeoPosition]
}

/** A guide as resolved: a concrete circle or infinite line. */
export type Guide = Circle | Line

/** Points where two guides meet; `gap` above `MEET` means they only come closest at the one point. */
export interface Meeting {
  points: GeoPosition[]
  gap: number
}

const hypot = Math.hypot

function circleCircle(c1: GeoPosition, r1: number, c2: GeoPosition, r2: number): Meeting {
  const dx = c2[0] - c1[0]
  const dy = c2[1] - c1[1]
  const d = hypot(dx, dy)
  if (d < 1e-12) return { points: [], gap: Infinity }
  const ux = dx / d
  const uy = dy / d
  const a = (d * d + r1 * r1 - r2 * r2) / (2 * d)
  const h2 = r1 * r1 - a * a
  if (h2 < 0) {
    // No crossing: the closest approach, which is the tangent point when the gap is about 0.
    let gap: number
    let t: number
    if (d > r1 + r2) {
      gap = d - r1 - r2
      t = r1 + gap / 2
    } else if (r1 > r2) {
      gap = r1 - d - r2
      t = r1 - gap / 2
    } else {
      gap = r2 - d - r1
      t = -(r1 + gap / 2)
    }
    return { points: [[c1[0] + ux * t, c1[1] + uy * t]], gap }
  }
  const h = Math.sqrt(h2)
  const mx = c1[0] + ux * a
  const my = c1[1] + uy * a
  return {
    points: [
      [mx - uy * h, my + ux * h],
      [mx + uy * h, my - ux * h]
    ],
    gap: 0
  }
}

function lineCircle(p: GeoPosition, q: GeoPosition, c: GeoPosition, r: number): Meeting {
  const length = hypot(q[0] - p[0], q[1] - p[1])
  const dx = (q[0] - p[0]) / length
  const dy = (q[1] - p[1]) / length
  const t = (c[0] - p[0]) * dx + (c[1] - p[1]) * dy
  const fx = p[0] + t * dx
  const fy = p[1] + t * dy
  const dist = hypot(c[0] - fx, c[1] - fy)
  if (dist > r) {
    const gap = dist - r
    return {
      points: [[fx + (((c[0] - fx) / dist) * gap) / 2, fy + (((c[1] - fy) / dist) * gap) / 2]],
      gap
    }
  }
  const h = Math.sqrt(r * r - dist * dist)
  return {
    points: [
      [fx - dx * h, fy - dy * h],
      [fx + dx * h, fy + dy * h]
    ],
    gap: 0
  }
}

function lineLine(p1: GeoPosition, q1: GeoPosition, p2: GeoPosition, q2: GeoPosition): Meeting {
  const d1 = [q1[0] - p1[0], q1[1] - p1[1]]
  const d2 = [q2[0] - p2[0], q2[1] - p2[1]]
  const den = d1[0] * d2[1] - d1[1] * d2[0]
  if (Math.abs(den) < 1e-12) return { points: [], gap: Infinity }
  const t = ((p2[0] - p1[0]) * d2[1] - (p2[1] - p1[1]) * d2[0]) / den
  return { points: [[p1[0] + t * d1[0], p1[1] + t * d1[1]]], gap: 0 }
}

export function intersect(g1: Guide, g2: Guide): Meeting {
  if (g1.type === 'circle' && g2.type === 'circle') return circleCircle(g1.c, g1.r, g2.c, g2.r)
  if (g1.type === 'line' && g2.type === 'line') return lineLine(g1.p, g1.q, g2.p, g2.q)
  if (g1.type === 'line' && g2.type === 'circle') return lineCircle(g1.p, g1.q, g2.c, g2.r)
  if (g1.type === 'circle' && g2.type === 'line') return lineCircle(g2.p, g2.q, g1.c, g1.r)
  return { points: [], gap: Infinity }
}

export function distanceToGuide(g: Guide, pt: GeoPosition): number {
  if (g.type === 'circle') return Math.abs(hypot(pt[0] - g.c[0], pt[1] - g.c[1]) - g.r)
  const [px, py] = g.p
  const [qx, qy] = g.q
  return Math.abs((qx - px) * (pt[1] - py) - (qy - py) * (pt[0] - px)) / hypot(qx - px, qy - py)
}

/** The point nearest `near`, the first on a tie; the first point when there is no hint. */
export function nearest<T extends GeoPosition>(points: readonly T[], near?: GeoPosition): T {
  if (!near) return points[0]
  let best = points[0]
  let bestDistance = Infinity
  for (const point of points) {
    const distance = hypot(point[0] - near[0], point[1] - near[1])
    if (distance < bestDistance) {
      best = point
      bestDistance = distance
    }
  }
  return best
}

/** The parallel line at signed distance `d`: positive to the left of p→q on screen. */
export function offsetLine(line: Line, d: number): Line {
  const [px, py] = line.p
  const [qx, qy] = line.q
  const length = hypot(qx - px, qy - py)
  const nx = (-(qy - py) / length) * d
  const ny = ((qx - px) / length) * d
  return {
    type: 'line',
    p: [px + nx, py + ny],
    q: [qx + nx, qy + ny]
  }
}

/** Centres of every circle of radius `r` tangent to both guides. */
export function filletCentres(g1: Guide, g2: Guide, r: number): GeoPosition[] {
  const offsets = (g: Guide): Guide[] => {
    if (g.type === 'line') return [offsetLine(g, r), offsetLine(g, -r)]
    const radii = [g.r + r, Math.abs(g.r - r)].filter(
      (radius, index, all) => radius > 1e-9 && all.indexOf(radius) === index
    )
    return radii.map((radius) => ({ type: 'circle', c: g.c, r: radius }))
  }
  const out: GeoPosition[] = []
  for (const a of offsets(g1)) {
    for (const b of offsets(g2)) {
      const { points, gap } = intersect(a, b)
      if (gap > MEET) continue
      for (const point of points) {
        if (out.every((o) => hypot(point[0] - o[0], point[1] - o[1]) > 1e-9)) out.push(point)
      }
    }
  }
  return out
}

/**
 * The common tangent lines of two circles, as the points they touch each at; a radius of 0 makes
 * one a point, giving the tangents from it. Outer tangents come first.
 */
export function tangentLines(
  c1: GeoPosition,
  r1: number,
  c2: GeoPosition,
  r2: number
): [GeoPosition, GeoPosition][] {
  const out: [GeoPosition, GeoPosition][] = []
  const dx = c2[0] - c1[0]
  const dy = c2[1] - c1[1]
  const d = hypot(dx, dy)
  if (d < 1e-12) return out
  const base = Math.atan2(dy, dx)
  for (const s2 of [1, -1]) {
    const cos = (r1 - s2 * r2) / d
    if (Math.abs(cos) > 1) continue
    for (const sg of [1, -1]) {
      const a = base + sg * Math.acos(cos)
      const n = [Math.cos(a), Math.sin(a)]
      out.push([
        [c1[0] + r1 * n[0], c1[1] + r1 * n[1]],
        [c2[0] + s2 * r2 * n[0], c2[1] + s2 * r2 * n[1]]
      ])
    }
  }
  return out
}

/** The tangent whose touch point on a real circle, not on a bare point, is nearest the hint. */
export function pickTangent(
  tangents: readonly [GeoPosition, GeoPosition][],
  r1: number,
  near?: GeoPosition
): [GeoPosition, GeoPosition] {
  if (!near) return tangents[0]
  const k = r1 > 0 ? 0 : 1
  let best = tangents[0]
  let bestDistance = Infinity
  for (const tangent of tangents) {
    const distance = hypot(tangent[k][0] - near[0], tangent[k][1] - near[1])
    if (distance < bestDistance) {
      best = tangent
      bestDistance = distance
    }
  }
  return best
}

/** The circle through three points, or null when they are on one line. */
export function circleThrough(
  a: GeoPosition,
  b: GeoPosition,
  c: GeoPosition
): { c: GeoPosition; r: number } | null {
  const [ax, ay] = a
  const [bx, by] = b
  const [cx, cy] = c
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
  if (Math.abs(d) < 1e-12) return null
  const ux =
    ((ax * ax + ay * ay) * (by - cy) +
      (bx * bx + by * by) * (cy - ay) +
      (cx * cx + cy * cy) * (ay - by)) /
    d
  const uy =
    ((ax * ax + ay * ay) * (cx - bx) +
      (bx * bx + by * by) * (ax - cx) +
      (cx * cx + cy * cy) * (bx - ax)) /
    d
  return { c: [ux, uy], r: hypot(ax - ux, ay - uy) }
}
