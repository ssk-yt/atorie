import type { GeoPosition } from '@open-pencil/scene-graph/geo-logo'

import type { Primitive, ResolvedShape } from './resolve'

/*
 * The mark as pixels (fork, docs/03 §1.6), for `geo_lint`'s thin-part check and `geo_preview`.
 * Drawn straight from the resolved arcs and lines with a scanline fill under the nonzero rule,
 * shapes painting in order (add lays ink, cut removes it), so it needs no renderer, runs the same
 * in the editor, a worker and the tests, and shows the construction rather than how someone
 * restyled the canvas.
 */

/** Where the pixels sit: pixel (0, 0)'s top-left corner is at `(x0, y0)`, `k` pixels per unit. */
export interface RasterView {
  x0: number
  y0: number
  k: number
}

/** How far a flattened arc may stray from the true one, in pixels. */
const FLATNESS = 0.1

/** One outline as a closed polyline in pixel coordinates. */
function flatten(prims: readonly Primitive[], view: RasterView): number[] {
  const out: number[] = []
  const px = (p: GeoPosition) => {
    out.push((p[0] - view.x0) * view.k, (p[1] - view.y0) * view.k)
  }
  for (const p of prims) {
    px(p.a)
    if (p.type === 'line') continue
    const r = p.r * view.k
    const step = r > FLATNESS ? 2 * Math.acos(1 - FLATNESS / r) : Math.PI / 2
    const pieces = Math.min(4096, Math.max(1, Math.ceil(p.delta / step)))
    const start = Math.atan2(p.a[1] - p.c[1], p.a[0] - p.c[0])
    const sweep = p.delta * (p.sweep ? 1 : -1)
    for (let i = 1; i < pieces; i++) {
      const t = start + (sweep * i) / pieces
      px([p.c[0] + p.r * Math.cos(t), p.c[1] + p.r * Math.sin(t)])
    }
  }
  return out
}

/** Each row's crossings, as x and winding pairs, at the row's pixel centres. */
function crossings(outline: readonly number[], height: number): number[][] {
  const rows: number[][] = Array.from({ length: height }, () => [])
  const n = outline.length / 2
  for (let i = 0; i < n; i++) {
    const x0 = outline[2 * i]
    const y0 = outline[2 * i + 1]
    const j = (i + 1) % n
    const x1 = outline[2 * j]
    const y1 = outline[2 * j + 1]
    if (y0 === y1) continue
    const dir = y1 > y0 ? 1 : -1
    const top = Math.min(y0, y1)
    const bottom = Math.max(y0, y1)
    // Half-open: a centre on the lower end belongs to the edge below.
    const first = Math.max(0, Math.ceil(top - 0.5))
    const last = Math.min(height - 1, Math.ceil(bottom - 0.5) - 1)
    for (let row = first; row <= last; row++) {
      const y = row + 0.5
      rows[row].push(x0 + ((y - y0) * (x1 - x0)) / (y1 - y0), dir)
    }
  }
  return rows
}

/** Lay (`value` 1) or remove (0) the pixels whose centres lie inside the outlines. */
function fill(
  pixels: Uint8Array,
  width: number,
  height: number,
  outlines: readonly number[][],
  value: 0 | 1
): void {
  const rows: number[][] = Array.from({ length: height }, () => [])
  for (const outline of outlines) {
    for (const [row, found] of crossings(outline, height).entries()) {
      for (const item of found) rows[row].push(item)
    }
  }
  for (const [row, found] of rows.entries()) {
    if (found.length === 0) continue
    const order = Array.from({ length: found.length / 2 }, (_, i) => i).toSorted(
      (a, b) => found[2 * a] - found[2 * b]
    )
    let winding = 0
    for (const [index, i] of order.entries()) {
      winding += found[2 * i + 1]
      if (winding === 0) continue
      const next = order.at(index + 1)
      if (next === undefined) break
      const from = Math.max(0, Math.ceil(found[2 * i] - 0.5))
      const to = Math.min(width, Math.ceil(found[2 * next] - 0.5))
      if (to > from) pixels.fill(value, row * width + from, row * width + to)
    }
  }
}

/** The mark as a `width` × `height` mask: 1 where there is ink. */
export function rasterize(
  shapes: readonly ResolvedShape[],
  view: RasterView,
  width: number,
  height: number
): Uint8Array {
  const pixels = new Uint8Array(width * height)
  for (const shape of shapes) {
    if (shape.prims.length === 0) continue
    fill(pixels, width, height, [flatten(shape.prims, view)], shape.op === 'add' ? 1 : 0)
  }
  return pixels
}

/** The share of each pixel the ink covers, 0–255, from `samples` × `samples` points per pixel. */
export function coverage(
  shapes: readonly ResolvedShape[],
  view: RasterView,
  width: number,
  height: number,
  samples: number
): Uint8Array {
  const fine = rasterize(
    shapes,
    { ...view, k: view.k * samples },
    width * samples,
    height * samples
  )
  const out = new Uint8Array(width * height)
  const fineWidth = width * samples
  const whole = samples * samples
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0
      for (let sy = 0; sy < samples; sy++) {
        const base = (y * samples + sy) * fineWidth + x * samples
        for (let sx = 0; sx < samples; sx++) sum += fine[base + sx]
      }
      out[y * width + x] = Math.round((sum * 255) / whole)
    }
  }
  return out
}
