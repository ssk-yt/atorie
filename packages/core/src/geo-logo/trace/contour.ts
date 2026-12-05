/*
 * Outlines to trace (fork, docs/03 §1.6): closed polylines, evenly sampled, with their corners
 * found and, when asked, small details dropped. Ported from the prototype's `arcfit.py`
 * (`resample`, `drop_details`, `corners`) and `lg.py` (`c_trace`'s simplify). Coordinates are in
 * working pixels, where the mark is about TRACE_SIZE across, the scale the prototype's
 * tolerances were tuned at.
 */

export type Contour = Float64Array

/** How large the mark is in working pixels. */
export const TRACE_SIZE = 1000
/** Half the window, in samples, a corner's turn is measured over. */
const CORNER_K = 3
/** A turn sharper than this is a corner. */
const CORNER_DEG = 42

export const pointCount = (c: Contour) => c.length / 2

/** The outline resampled every `step` along its length, at least 8 points. */
export function resample(c: Contour, step: number): Contour {
  const n = pointCount(c)
  const lengths = new Float64Array(n + 1)
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    lengths[i + 1] = lengths[i] + Math.hypot(c[2 * j] - c[2 * i], c[2 * j + 1] - c[2 * i + 1])
  }
  const total = lengths[n]
  const count = Math.max(8, Math.round(total / step))
  const out = new Float64Array(2 * count)
  let seg = 0
  for (let k = 0; k < count; k++) {
    const s = (total * k) / count
    while (seg < n - 1 && lengths[seg + 1] <= s) seg++
    const span = lengths[seg + 1] - lengths[seg]
    const t = span > 0 ? (s - lengths[seg]) / span : 0
    const j = (seg + 1) % n
    out[2 * k] = c[2 * seg] + (c[2 * j] - c[2 * seg]) * t
    out[2 * k + 1] = c[2 * seg + 1] + (c[2 * j + 1] - c[2 * seg + 1]) * t
  }
  return out
}

/** The area an outline encloses, unsigned. */
export function area(c: Contour): number {
  const n = pointCount(c)
  let sum = 0
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    sum += c[2 * i] * c[2 * j + 1] - c[2 * j] * c[2 * i + 1]
  }
  return Math.abs(sum) / 2
}

/** Whether (x, y) lies inside the outline, by the even-odd rule. */
export function contains(c: Contour, x: number, y: number): boolean {
  const n = pointCount(c)
  let inside = false
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = c[2 * i]
    const yi = c[2 * i + 1]
    const xj = c[2 * j]
    const yj = c[2 * j + 1]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/** A binary heap of [key, stamp, index], least key first. */
class Heap {
  private readonly items: [number, number, number][] = []

  get size() {
    return this.items.length
  }

  push(item: [number, number, number]) {
    const a = this.items
    a.push(item)
    let i = a.length - 1
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (a[parent][0] <= a[i][0]) break
      ;[a[parent], a[i]] = [a[i], a[parent]]
      i = parent
    }
  }

  pop(): [number, number, number] | undefined {
    const a = this.items
    const top = a[0]
    const last = a.pop()
    if (a.length > 0 && last) {
      a[0] = last
      let i = 0
      for (;;) {
        const l = 2 * i + 1
        const r = l + 1
        let m = i
        if (l < a.length && a[l][0] < a[m][0]) m = l
        if (r < a.length && a[r][0] < a[m][0]) m = r
        if (m === i) break
        ;[a[m], a[i]] = [a[i], a[m]]
        i = m
      }
    }
    return top
  }
}

/**
 * Visvalingam–Whyatt on a closed outline: the vertex whose triangle with its neighbours is
 * smallest goes, again and again, until every triangle left is at least `minArea`. Small spikes
 * and notches vanish; straight runs stay straight and large corners stay sharp.
 */
export function dropDetails(c: Contour, minArea: number): Contour {
  const n = pointCount(c)
  const prev = Array.from({ length: n }, (_, i) => (i - 1 + n) % n)
  const next = Array.from({ length: n }, (_, i) => (i + 1) % n)
  const alive = new Uint8Array(n).fill(1)
  const stamp = new Int32Array(n)
  const triangle = (i: number) => {
    const a = prev[i]
    const b = next[i]
    return (
      Math.abs(
        (c[2 * i] - c[2 * a]) * (c[2 * b + 1] - c[2 * a + 1]) -
          (c[2 * i + 1] - c[2 * a + 1]) * (c[2 * b] - c[2 * a])
      ) / 2
    )
  }
  const heap = new Heap()
  for (let i = 0; i < n; i++) heap.push([triangle(i), 0, i])
  let left = n
  while (heap.size > 0 && left > 8) {
    const [size, st, i] = heap.pop() as [number, number, number]
    if (!alive[i] || st !== stamp[i]) continue
    if (size >= minArea) break
    alive[i] = 0
    left--
    const a = prev[i]
    const b = next[i]
    next[a] = b
    prev[b] = a
    for (const j of [a, b]) {
      stamp[j]++
      heap.push([triangle(j), stamp[j], j])
    }
  }
  const out: number[] = []
  for (let i = 0; i < n; i++) if (alive[i]) out.push(c[2 * i], c[2 * i + 1])
  return Float64Array.from(out)
}

/** Where the outline turns sharply, at least 2·CORNER_K samples apart; one, if it never does. */
export function corners(c: Contour): number[] {
  const n = pointCount(c)
  const k = CORNER_K
  const turn = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const p = (i - k + n * k) % n
    const q = (i + k) % n
    const ax = c[2 * i] - c[2 * p]
    const ay = c[2 * i + 1] - c[2 * p + 1]
    const bx = c[2 * q] - c[2 * i]
    const by = c[2 * q + 1] - c[2 * i + 1]
    turn[i] = Math.abs((Math.atan2(ax * by - ay * bx, ax * bx + ay * by) * 180) / Math.PI)
  }
  const order = Array.from({ length: n }, (_, i) => i).toSorted((a, b) => turn[b] - turn[a])
  const found: number[] = []
  for (const i of order) {
    if (turn[i] < CORNER_DEG) break
    if (found.every((j) => Math.min((i - j + n) % n, (j - i + n) % n) > 2 * k)) found.push(i)
  }
  if (found.length === 0) found.push(order[0])
  return found.toSorted((a, b) => a - b)
}

export interface SimplifyOptions {
  /** Details smaller than this share of the mark's size, in percent, are dropped. */
  simplify: number
  /** Points that nearly stand on the lowest line are put on it. */
  ground: boolean
}

/**
 * The outlines with holes and islands smaller than a detail dropped, small spikes and notches
 * smoothed away, and the feet put on the ground line; and the fit tolerance a detail allows, and
 * where the ground line is.
 */
export function simplified(
  contours: readonly Contour[],
  options: SimplifyOptions,
  tolerance: number
): { contours: Contour[]; tolerance: number; detail: number; ground?: number } {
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
  const detail = (options.simplify / 100) * Math.max(x1 - x0, y1 - y0)
  const out: Contour[] = []
  for (const c of contours) {
    if (area(c) < (detail * detail) / 2) continue
    const grounded = c.slice()
    if (options.ground) {
      for (let i = 1; i < grounded.length; i += 2)
        if (grounded[i] > y1 - 0.6 * detail) grounded[i] = y1
    }
    out.push(resample(dropDetails(grounded, (detail * detail) / 2), 1))
  }
  return {
    contours: out,
    tolerance: Math.max(tolerance, detail / 4),
    detail,
    ...(options.ground && { ground: y1 })
  }
}
