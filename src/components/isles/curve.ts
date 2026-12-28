import type { Vector } from '@open-pencil/scene-graph/primitives'

export interface Box {
  left: number
  top: number
  width: number
  height: number
}

/** How far under the upper isle the shared crossbar runs, at most. */
const BAR = 32
const CORNER = 8

/** A path through points, its corners rounded. */
function rounded(points: Vector[]): string {
  return points
    .map((at, i) => {
      const before = i > 0 ? points.at(i - 1) : undefined
      const after = points.at(i + 1)
      if (!before) return `M${at.x} ${at.y}`
      if (!after) return `L${at.x} ${at.y}`
      const toward = (end: Vector) => {
        const length = Math.hypot(end.x - at.x, end.y - at.y)
        const k = length ? Math.min(CORNER, length / 2) / length : 0
        return `${at.x + (end.x - at.x) * k} ${at.y + (end.y - at.y) * k}`
      }
      return `L${toward(before)}Q${at.x} ${at.y} ${toward(after)}`
    })
    .join('')
}

/**
 * The line joining two isles: down from the middle of the upper one to a crossbar its lines share,
 * and on to the lower one, `headroom` above it where its name stands. Isles side by side are
 * joined straight across.
 */
export function linkLine(one: Box, two: Box, headroom = 0) {
  const [upper, lower] = one.top <= two.top ? [one, two] : [two, one]
  const x = (box: Box) => box.left + box.width / 2
  const bottom = upper.top + upper.height
  if (lower.top >= bottom) {
    const end = Math.max(bottom + 2, lower.top - headroom)
    const bar = bottom + Math.min((end - bottom) / 2, BAR)
    return {
      path: rounded([
        { x: x(upper), y: bottom },
        { x: x(upper), y: bar },
        { x: x(lower), y: bar },
        { x: x(lower), y: end }
      ]),
      middle: { x: x(lower), y: (bar + end) / 2 }
    }
  }
  const [left, right] = one.left <= two.left ? [one, two] : [two, one]
  const y = (lower.top + Math.min(bottom, lower.top + lower.height)) / 2
  const [from, to] = [left.left + left.width, right.left]
  return { path: `M${from} ${y}L${to} ${y}`, middle: { x: (from + to) / 2, y } }
}
