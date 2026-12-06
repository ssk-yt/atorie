import { describe, expect, test } from 'bun:test'

import type { GeoConstruction } from '@open-pencil/scene-graph/geo-logo'

import { applyCommands } from '#core/geo-logo/commands'
import { planReplay, REPLAY_MAX_MS } from '#core/geo-logo/replay'

const EMPTY: GeoConstruction = {
  version: 1,
  field: [0, 0, 100, 100],
  unit: 1,
  guides: {},
  points: {},
  shapes: []
}

function applied(text: string, start = EMPTY): GeoConstruction {
  const result = applyCommands(start, text)
  if (!result.ok) throw new Error(`line ${result.line}: ${result.error}`)
  return result.construction
}

/** A disc and a bar across it, with no mark yet. */
const GUIDES = applied(['circle o 50,50 30', 'line h 0,50 100,50'].join('\n'))
/** The same guides, with the disc as the mark. */
const MARKED = applied('shape s --circle o', GUIDES)

describe('replaying a change to a logo’s construction (docs/05 §4.9)', () => {
  test('a new logo draws every guide in order, one after another, then traces the mark', () => {
    const plan = planReplay(undefined, MARKED)
    if (!plan) throw new Error('nothing to replay')
    expect(plan.added.map((t) => t.guide.id)).toEqual(['o', 'h'])
    expect(plan.kept).toEqual([])
    expect(plan.added[1].start).toBeGreaterThan(plan.added[0].start)
    expect(plan.markChanged).toBe(true)
    expect(plan.traceStart).toBeGreaterThanOrEqual(plan.added[1].end)
    expect(plan.fillEnd).toBeGreaterThan(plan.traceEnd)
    expect(plan.total).toBeGreaterThan(plan.fillEnd)
  })

  test('lines are drawn cut to the field', () => {
    const plan = planReplay(undefined, GUIDES)
    const line = plan?.added.find((t) => t.guide.id === 'h')?.guide
    expect(line).toEqual({ id: 'h', type: 'line', a: [0, 50], b: [100, 50] })
  })

  test('guides that stay are kept, and only the new mark is traced', () => {
    const plan = planReplay(GUIDES, MARKED)
    expect(plan?.kept.map((g) => g.id)).toEqual(['o', 'h'])
    expect(plan?.added).toEqual([])
    expect(plan?.markChanged).toBe(true)
    // Only the mark's new joints pop up before it is traced.
    expect(plan?.traceStart).toBeLessThanOrEqual(300)
  })

  test('a moved guide is drawn again and its old place fades; a removed one fades', () => {
    const moved = applied('rm h\nset o r=35', GUIDES)
    const plan = planReplay(GUIDES, moved)
    expect(plan?.added.map((t) => t.guide.id)).toEqual(['o'])
    expect(plan?.removed.map((g) => g.id).toSorted()).toEqual(['h', 'o'])
    expect(plan?.markChanged).toBe(false)
  })

  test('no change replays nothing', () => {
    expect(planReplay(MARKED, MARKED)).toBeNull()
  })

  test('a large change still fits the time a replay may take', () => {
    const many = applied(
      Array.from({ length: 120 }, (_, i) => `circle c${i} 50,50 ${1 + i * 0.3}`).join('\n')
    )
    const plan = planReplay(undefined, many)
    expect(plan?.total).toBeLessThanOrEqual(REPLAY_MAX_MS + 1e-6)
    expect(plan?.added).toHaveLength(120)
  })
})
