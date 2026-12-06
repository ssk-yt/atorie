import type { GeoConstruction, GeoPosition } from '@open-pencil/scene-graph/geo-logo'

/** The part of the line through a and b inside the box, or null. */
export function clipLine(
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
