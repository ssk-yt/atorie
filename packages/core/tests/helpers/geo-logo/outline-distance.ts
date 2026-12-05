import type { Primitive, ResolvedShape } from '#core/geo-logo/resolve'

/** Points along resolved outlines, about `step` apart. */
export function outlinePoints(shapes: readonly ResolvedShape[], step: number): Float64Array {
  const out: number[] = []
  const push = (p: Primitive) => {
    if (p.type === 'line') {
      const n = Math.max(1, Math.ceil(Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1]) / step))
      for (let i = 0; i < n; i++)
        out.push(p.a[0] + ((p.b[0] - p.a[0]) * i) / n, p.a[1] + ((p.b[1] - p.a[1]) * i) / n)
      return
    }
    const n = Math.max(1, Math.ceil((p.r * p.delta) / step))
    const start = Math.atan2(p.a[1] - p.c[1], p.a[0] - p.c[0])
    const sweep = p.delta * (p.sweep ? 1 : -1)
    for (let i = 0; i < n; i++) {
      const t = start + (sweep * i) / n
      out.push(p.c[0] + p.r * Math.cos(t), p.c[1] + p.r * Math.sin(t))
    }
  }
  for (const shape of shapes) for (const p of shape.prims) push(p)
  return Float64Array.from(out)
}

/** Polylines' points, each closed polyline densified to about `step`. */
export function polylinePoints(polylines: readonly Float64Array[], step: number): Float64Array {
  const out: number[] = []
  for (const c of polylines) {
    const n = c.length / 2
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const k = Math.max(
        1,
        Math.ceil(Math.hypot(c[2 * j] - c[2 * i], c[2 * j + 1] - c[2 * i + 1]) / step)
      )
      for (let s = 0; s < k; s++)
        out.push(
          c[2 * i] + ((c[2 * j] - c[2 * i]) * s) / k,
          c[2 * i + 1] + ((c[2 * j + 1] - c[2 * i + 1]) * s) / k
        )
    }
  }
  return Float64Array.from(out)
}

/** For each point of `from`, the distance to the nearest point of `to`: their mean and largest. */
export function nearestDistances(from: Float64Array, to: Float64Array, cell = 4) {
  const grid = new Map<string, number[]>()
  for (let i = 0; i < to.length; i += 2) {
    const key = `${Math.floor(to[i] / cell)},${Math.floor(to[i + 1] / cell)}`
    const list = grid.get(key)
    if (list) list.push(i)
    else grid.set(key, [i])
  }
  let sum = 0
  let max = 0
  let worst: [number, number] = [0, 0]
  for (let i = 0; i < from.length; i += 2) {
    const gx = Math.floor(from[i] / cell)
    const gy = Math.floor(from[i + 1] / cell)
    let best = Infinity
    const look = (cx: number, cy: number) => {
      for (const j of grid.get(`${cx},${cy}`) ?? [])
        best = Math.min(best, Math.hypot(from[i] - to[j], from[i + 1] - to[j + 1]))
    }
    for (let ring = 0; ring < 256 && best > (ring - 1) * cell; ring++) {
      if (ring === 0) look(gx, gy)
      for (let d = -ring; d < ring; d++) {
        look(gx + d, gy - ring)
        look(gx + ring, gy + d)
        look(gx - d, gy + ring)
        look(gx - ring, gy - d)
      }
    }
    sum += best
    if (best > max) {
      max = best
      worst = [from[i], from[i + 1]]
    }
  }
  return { mean: sum / (from.length / 2), max, worst }
}
