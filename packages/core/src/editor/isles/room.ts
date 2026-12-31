import type { Rect } from '@open-pencil/scene-graph/primitives'

/** Room an isle that grew or was placed leaves to what stands beside it. */
export const ISLE_GAP = 160

export interface PlacedBox extends Rect {
  id: string
}

type Direction = 'right' | 'left' | 'down' | 'up'

/** More pushes than any page of isles needs; a page past it is left as far as it got. */
const PUSH_LIMIT = 10_000

/** How far each way `box` goes to stand `gap` clear of `by`. */
function clearances(by: Rect, box: Rect, gap: number): Record<Direction, number> {
  return {
    right: by.x + by.width + gap - box.x,
    left: box.x + box.width + gap - by.x,
    down: by.y + by.height + gap - box.y,
    up: box.y + box.height + gap - by.y
  }
}

export function boxesOverlap(a: Rect, b: Rect): boolean {
  return Object.values(clearances(a, b, 0)).every((distance) => distance > 0)
}

/**
 * Moves the boxes standing too near `anchorId` out of its way, and those they would then stand on,
 * each the shortest way. Returns where the moved ones go; the anchor stays.
 */
export function makeRoom(
  boxes: readonly PlacedBox[],
  anchorId: string,
  gap = ISLE_GAP
): PlacedBox[] {
  const placed = new Map(boxes.map((box) => [box.id, { ...box }]))
  // A box keeps the way it was first pushed, so two boxes never push each other back and forth.
  const ways = new Map<string, Direction>()
  const queue = [anchorId]
  for (let next = 0; next < queue.length && next < PUSH_LIMIT; next++) {
    const by = placed.get(queue[next])
    if (!by) continue
    for (const box of placed.values()) {
      if (box.id === by.id || box.id === anchorId) continue
      const distances = clearances(by, box, gap)
      if (Object.values(distances).some((distance) => distance <= 0)) continue
      const way = ways.get(box.id) ?? nearest(distances)
      ways.set(box.id, way)
      if (way === 'right') box.x += distances.right
      else if (way === 'left') box.x -= distances.left
      else if (way === 'down') box.y += distances.down
      else box.y -= distances.up
      queue.push(box.id)
    }
  }
  return [...placed.values()].filter((box) => ways.has(box.id))
}

function nearest(distances: Record<Direction, number>): Direction {
  const ways: Direction[] = ['right', 'left', 'down', 'up']
  return ways.reduce((best, way) => (distances[way] < distances[best] ? way : best))
}
