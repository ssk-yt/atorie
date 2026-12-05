import type { Contour } from './contour'

/*
 * Splitting a smooth stretch of outline into the fewest arcs and straight lines that stay within
 * the tolerance (fork, docs/03 §1.6). Ported from the prototype's `arcfit.py` (`fit_err`,
 * `segment`): how far each start can reach is found by galloping and halving, then a dynamic
 * programme picks the fewest pieces.
 */

/** The shortest piece, in samples, the split may make. */
const MIN_LEN = 4

/** The points of a stretch: indices into a contour, `count` of them from `start`, wrapping. */
export interface Stretch {
  c: Contour
  /** Contour indices of the stretch's points, in order. */
  ids: Int32Array
}

/**
 * How far points `i..j` of the stretch stray from their best straight line or circle; an arc
 * sweeping more than about 200° does not count, which keeps tangent arcs stable.
 */
export function fitError(s: Stretch, i: number, j: number): number {
  const { c, ids } = s
  const n = j - i + 1
  let mx = 0
  let my = 0
  for (let k = i; k <= j; k++) {
    mx += c[2 * ids[k]]
    my += c[2 * ids[k] + 1]
  }
  mx /= n
  my /= n
  let sxx = 0
  let sxy = 0
  let syy = 0
  let sxr = 0
  let syr = 0
  let srr = 0
  for (let k = i; k <= j; k++) {
    const dx = c[2 * ids[k]] - mx
    const dy = c[2 * ids[k] + 1] - my
    const rr = dx * dx + dy * dy
    sxx += dx * dx
    sxy += dx * dy
    syy += dy * dy
    sxr += dx * rr
    syr += dy * rr
    srr += rr
  }
  // The line: the minor axis of the points' spread is its normal.
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy)
  const nx = -Math.sin(theta)
  const ny = Math.cos(theta)
  let line = 0
  for (let k = i; k <= j; k++)
    line = Math.max(line, Math.abs((c[2 * ids[k]] - mx) * nx + (c[2 * ids[k] + 1] - my) * ny))
  if (n < 4) return line
  // The circle (Kåsa): least squares of 2 d·s + t = |d|², which decouples for centred points.
  const det = 4 * (sxx * syy - sxy * sxy)
  if (Math.abs(det) < 1e-12) return line
  const sx = (2 * (sxr * syy - syr * sxy)) / det
  const sy = (2 * (syr * sxx - sxr * sxy)) / det
  const r2 = srr / n + sx * sx + sy * sy
  if (r2 <= 0) return line
  const r = Math.sqrt(r2)
  const chord = Math.hypot(c[2 * ids[j]] - c[2 * ids[i]], c[2 * ids[j] + 1] - c[2 * ids[i] + 1])
  if (n > 1.75 * Math.PI * r || (chord < 0.6 * r && n > Math.PI * r)) return line
  let circle = 0
  for (let k = i; k <= j; k++) {
    const dx = c[2 * ids[k]] - mx - sx
    const dy = c[2 * ids[k] + 1] - my - sy
    circle = Math.max(circle, Math.abs(Math.hypot(dx, dy) - r))
    if (circle >= line) return line
  }
  return circle
}

/** The furthest point each start can reach with one piece within `tolerance`. */
function reaches(s: Stretch, tolerance: number): Int32Array {
  const n = s.ids.length
  const reach = new Int32Array(n)
  for (let i = 0; i < n - 1; i++) {
    let lo = i + 1
    let hi = i + 1
    let step = 2
    while (hi < n - 1) {
      const j = Math.min(n - 1, i + step)
      if (fitError(s, i, j) <= tolerance) {
        lo = j
        hi = j
        step *= 2
        if (j === n - 1) break
      } else {
        hi = j
        break
      }
    }
    if (lo !== hi) {
      let a = lo
      let b = hi
      while (b - a > 1) {
        const m = (a + b) >> 1
        if (fitError(s, i, m) <= tolerance) a = m
        else b = m
      }
      lo = a
    }
    reach[i] = lo
  }
  return reach
}

const NONE = 1e9

/** The fewest pieces covering the stretch, as the indices where they meet, ends included. */
export function segment(s: Stretch, tolerance: number, minLength = MIN_LEN): number[] {
  const n = s.ids.length
  if (n <= Math.max(3, minLength)) return [0, n - 1]
  const reach = reaches(s, tolerance)
  const best = new Float64Array(n).fill(NONE)
  const back = new Int32Array(n)
  best[0] = 0
  for (let i = 0; i < n - 1; i++) {
    if (best[i] >= NONE) continue
    for (let j = i + minLength; j <= reach[i]; j++) {
      // No stub shorter than minLength at either end.
      if (j > n - 1 - minLength && j !== n - 1) continue
      if (best[i] + 1 < best[j]) {
        best[j] = best[i] + 1
        back[j] = i
      }
    }
  }
  if (best[n - 1] >= NONE) return minLength > 1 ? segment(s, tolerance, 1) : [0, n - 1]
  const out = [n - 1]
  while (out[out.length - 1] !== 0) out.push(back[out[out.length - 1]])
  return out.toReversed()
}
