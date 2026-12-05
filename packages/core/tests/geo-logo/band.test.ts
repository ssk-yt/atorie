import { describe, expect, test } from 'bun:test'

import { BandError, bandPath, parseBandPath } from '#core/geo-logo/band'

type Point = [number, number]

/** Points along a cubic. */
function cubicPoints(c: readonly Point[]): Point[] {
  return Array.from({ length: 400 }, (_, s) => {
    const t = (s + 1) / 400
    const w = [(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t * t, t ** 3]
    return [
      w[0] * c[0][0] + w[1] * c[1][0] + w[2] * c[2][0] + w[3] * c[3][0],
      w[0] * c[0][1] + w[1] * c[1][1] + w[2] * c[2][1] + w[3] * c[3][1]
    ]
  })
}

/** Points along path data made of M, C, L and Z. */
function outline(d: string): Point[] {
  const numbers = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
  const commands = d.match(/[MCLZ]/g) ?? []
  const pts: Point[] = []
  let i = 0
  let current: Point = [0, 0]
  for (const command of commands) {
    if (command === 'M' || command === 'L') {
      current = [numbers[i], numbers[i + 1]]
      i += 2
      pts.push(current)
    } else if (command === 'C') {
      const c: Point[] = [
        current,
        [numbers[i], numbers[i + 1]],
        [numbers[i + 2], numbers[i + 3]],
        [numbers[i + 4], numbers[i + 5]]
      ]
      i += 6
      for (const p of cubicPoints(c)) pts.push(p)
      current = c[3]
    }
  }
  return pts
}

/** The least and greatest of some numbers. */
function extent(values: readonly number[]): [number, number] {
  let lo = Infinity
  let hi = -Infinity
  for (const value of values) {
    lo = Math.min(lo, value)
    hi = Math.max(hi, value)
  }
  return [lo, hi]
}

/** How wide the band is across x, from the outline's top and bottom there. */
function widthAt(pts: readonly Point[], x: number): number {
  const [lo, hi] = extent(pts.filter((p) => Math.abs(p[0] - x) < 0.6).map((p) => p[1]))
  return hi - lo
}

describe('geo_band (docs/03 §1.6)', () => {
  test('a band tapering at both ends keeps its width between the tapers, not a lens', () => {
    const band = bandPath('M0 0L100 0', {
      width: 10,
      taper: 'both',
      side: 'center',
      taperLength: 0.15
    })
    const pts = outline(band.d)
    for (const x of [20, 35, 50, 65, 80]) expect(widthAt(pts, x)).toBeCloseTo(10, 1)
    expect(widthAt(pts, 5)).toBeLessThan(9)
    expect(widthAt(pts, 5)).toBeGreaterThan(3)
    expect(band.pieces).toBeGreaterThanOrEqual(6)
  })

  test('the edges follow a curve within 2% of the width', () => {
    const band = bandPath('M10 50C30 10 70 10 90 50', {
      width: 6,
      taper: 'none',
      side: 'center',
      taperLength: 0.35
    })
    // The arch's top is at (50, 20); the band straddles it from y 17 to 23.
    const [top, bottom] = extent(
      outline(band.d)
        .filter((p) => Math.abs(p[0] - 50) < 0.5)
        .map((p) => p[1])
    )
    expect(top).toBeCloseTo(17, 1)
    expect(bottom).toBeCloseTo(23, 1)
  })

  test('left and right put the band on that side of the curve as seen on screen', () => {
    const left = outline(
      bandPath('M0 0L100 0', {
        width: 4,
        taper: 'none',
        side: 'left',
        taperLength: 0
      }).d
    )
    const right = outline(
      bandPath('M0 0L100 0', {
        width: 4,
        taper: 'none',
        side: 'right',
        taperLength: 0
      }).d
    )
    // Travelling right with y down, left is up (negative y).
    expect(extent(left.map((p) => p[1]))).toEqual([expect.closeTo(-4, 3), expect.closeTo(0, 3)])
    expect(extent(right.map((p) => p[1]))).toEqual([expect.closeTo(0, 3), expect.closeTo(4, 3)])
  })

  test('only one open curve of absolute M, C and L is taken', () => {
    expect(() => parseBandPath('m0 0l10 0')).toThrow(BandError)
    expect(() => parseBandPath('M0 0L10 0M20 0L30 0')).toThrow(BandError)
    expect(() => parseBandPath('M0 0')).toThrow('no segments')
    expect(() => parseBandPath('M0 0C1 2 3')).toThrow('C needs 6 numbers')
    expect(parseBandPath('M0 0 10 0')).toHaveLength(1)
  })
})
