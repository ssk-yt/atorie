import type { GeoAck } from '@open-pencil/scene-graph/geo-logo'

import { components, contacts, inverted, opened, squaredDistance } from './distance'
import { formatG } from './format'
import { rasterize } from './raster'
import type { Box, ResolvedShape } from './resolve'

/*
 * Thin parts and thin gaps (fork, docs/03 §1.6): the mark at about 640 pixels, opened with a disc
 * as wide as THIN of the mark; what the disc cannot reach is too narrow to survive at small sizes.
 * Ported from the prototype's `lint.py`. Slivers shaved off sharp corners are left out by size,
 * as there; but a narrow neck, which borders the rest on two sides, is kept however short, so the
 * narrow gap between two separate parts that the prototype missed is reported.
 */

/** Parts and gaps narrower than this share of the mark's size. */
export const THIN = 0.025
const PIXELS = 640
/** An acknowledged place covers what lies this share of the mark's size from it. */
const ACK_REACH = 0.05

export interface ThinFinding {
  at: [number, number]
  text: string
}

export interface ThinFindings {
  parts: ThinFinding[]
  gaps: ThinFinding[]
  acknowledged: number
}

interface Grid {
  width: number
  height: number
  x0: number
  y0: number
  k: number
  /** The radius of the disc, in pixels. */
  radius: number
  size: number
}

function narrow(
  mask: Uint8Array,
  grid: Grid,
  what: 'ink' | 'gap',
  acks: readonly GeoAck[],
  counts: { acknowledged: number }
): ThinFinding[] {
  const { width, height, k, radius, size } = grid
  const inside = squaredDistance(inverted(mask), width, height)
  const kept = opened(mask, inside, width, height, radius)
  const lost = new Uint8Array(mask.length)
  for (let i = 0; i < mask.length; i++) lost[i] = mask[i] && !kept[i] ? 1 : 0
  const out: ThinFinding[] = []
  const reach2 = (ACK_REACH * size) ** 2
  for (const piece of components(lost, width, height)) {
    if (piece.length < 5 * radius * radius && contacts(piece, kept, width, height) < 2) continue
    let sx = 0
    let sy = 0
    let deepest = 0
    let acknowledged = false
    for (const i of piece) {
      const px = i % width
      const py = (i - px) / width
      const x = grid.x0 + (px + 0.5) / k
      const y = grid.y0 + (py + 0.5) / k
      sx += x
      sy += y
      deepest = Math.max(deepest, inside[i])
      acknowledged ||= acks.some((ack) => (x - ack.at[0]) ** 2 + (y - ack.at[1]) ** 2 < reach2)
    }
    if (acknowledged) {
      counts.acknowledged++
      continue
    }
    const wide = (2 * Math.sqrt(deepest)) / k
    const at: [number, number] = [sx / piece.length, sy / piece.length]
    out.push({
      at,
      text:
        `${what} around ${formatG(at[0], 3)},${formatG(at[1], 3)}: about ${formatG(wide, 2)} wide ` +
        `(${((wide / size) * 100).toFixed(1)}% of the mark)`
    })
  }
  return out
}

/** The mark's thin parts and gaps, leaving out those near an acknowledged place. */
export function thinFindings(
  shapes: readonly ResolvedShape[],
  box: Box,
  acks: readonly GeoAck[]
): ThinFindings {
  const size = Math.max(box[2] - box[0], box[3] - box[1])
  if (!(size > 0)) return { parts: [], gaps: [], acknowledged: 0 }
  const pad = 0.08 * size
  const k = PIXELS / (size + 2 * pad)
  const grid: Grid = {
    width: Math.round((box[2] - box[0] + 2 * pad) * k),
    height: Math.round((box[3] - box[1] + 2 * pad) * k),
    x0: box[0] - pad,
    y0: box[1] - pad,
    k,
    radius: Math.max(2, Math.round((THIN * size * k) / 2)),
    size
  }
  const ink = rasterize(shapes, grid, grid.width, grid.height)
  const counts = { acknowledged: 0 }
  const parts = narrow(ink, grid, 'ink', acks, counts)
  const gaps = narrow(inverted(ink), grid, 'gap', acks, counts)
  return { parts, gaps, acknowledged: counts.acknowledged }
}
