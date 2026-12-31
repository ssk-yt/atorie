import { computeBounds } from '@open-pencil/scene-graph/geometry'
import type { Rect, Vector } from '@open-pencil/scene-graph/primitives'

/** Spots looked at before giving up on one near the wish and going past everything. */
const MAX_TRIES = 2000

/**
 * The spot nearest `wish` where a block of `size` stands at least `gap` from everything in
 * `taken` (fork). A blocked spot is tried again just past what blocks it, on each side, nearest
 * first, so the block lines up with what it ends up beside.
 */
export function nearestFreeSpot(
  size: Pick<Rect, 'width' | 'height'>,
  wish: Vector,
  taken: readonly Rect[],
  gap: number
): Vector {
  const start = { x: Math.round(wish.x), y: Math.round(wish.y) }
  const blockerAt = (at: Vector) =>
    taken.find(
      (box) =>
        at.x < box.x + box.width + gap &&
        at.x + size.width + gap > box.x &&
        at.y < box.y + box.height + gap &&
        at.y + size.height + gap > box.y
    )
  const seen = new Set<string>()
  const waiting: { at: Vector; far: number }[] = []
  const consider = (at: Vector) => {
    const key = `${at.x},${at.y}`
    if (seen.has(key)) return
    seen.add(key)
    waiting.push({ at, far: Math.hypot(at.x - start.x, at.y - start.y) })
  }
  consider(start)
  for (let tries = 0; tries < MAX_TRIES; tries += 1) {
    let next = 0
    for (let i = 1; i < waiting.length; i += 1) if (waiting[i].far < waiting[next].far) next = i
    const [spot] = waiting.splice(next, 1)
    const box = blockerAt(spot.at)
    if (!box) return spot.at
    consider({ x: Math.ceil(box.x + box.width + gap), y: spot.at.y })
    consider({ x: spot.at.x, y: Math.ceil(box.y + box.height + gap) })
    consider({ x: Math.floor(box.x - gap - size.width), y: spot.at.y })
    consider({ x: spot.at.x, y: Math.floor(box.y - gap - size.height) })
  }
  const all = computeBounds(taken)
  return { x: Math.ceil(all.x + all.width + gap), y: start.y }
}
