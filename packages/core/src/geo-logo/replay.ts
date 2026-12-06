import type { GeoConstruction, GeoPosition } from '@open-pencil/scene-graph/geo-logo'

import { clipLine } from './clip'
import type { Guide } from './intersect'
import { runs, type Run } from './outline'
import { primitiveLength, resolve, type ResolvedShape } from './resolve'

/*
 * A change to a logo's construction, replayed on the canvas (fork, docs/05 §4.9): the guides that
 * stay are there from the start, the new ones are drawn one after another (a circle sweeping round
 * from its top, a line running from one end), the removed ones fade, the joints of the mark pop up,
 * and a changed mark is traced along its outline and then filled. It only shows the change; the
 * document holds it already.
 */

export type ReplayGuide =
  | { id: string; type: 'circle'; c: GeoPosition; r: number }
  | { id: string; type: 'line'; a: GeoPosition; b: GeoPosition }

export interface TimedGuide {
  guide: ReplayGuide
  /** Milliseconds from the start of the replay. */
  start: number
  end: number
}

export interface TimedPoint {
  at: GeoPosition
  start: number
}

export interface ReplayPlan {
  /** The field after the change, which the frame shows. */
  field: GeoConstruction['field']
  kept: ReplayGuide[]
  added: TimedGuide[]
  removed: ReplayGuide[]
  /** The mark's joints that are new. */
  points: TimedPoint[]
  /** The mark before and after the change. */
  before: Run[]
  after: Run[]
  markChanged: boolean
  /** Removed guides are gone by this time. */
  fadeEnd: number
  /** A changed mark is traced from `traceStart` to `traceEnd`, and filled by `fillEnd`. */
  traceStart: number
  traceEnd: number
  fillEnd: number
  total: number
}

/** The whole replay is squeezed into this, so the canvas soon shows the document again. */
export const REPLAY_MAX_MS = 4000
/** How long one new guide takes to draw, at most and at least. */
const GUIDE_MS = 360
const MIN_GUIDE_MS = 140
/** Between the starts of two guides, at most; all of them start within `GUIDES_MS`. */
const STAGGER_MS = 220
const GUIDES_MS = 1800
const POINTS_MS = 300
const FADE_MS = 300
/** Tracing the mark takes this per its size's length of outline, within the bounds. */
const TRACE_MS_PER_SIZE = 260
const TRACE_MS = [600, 1400] as const
const FILL_MS = 400
const HOLD_MS = 250

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))

/** The guides as drawn: circles whole, lines cut to the field. */
function drawnGuides(
  guides: Record<string, Guide>,
  field: GeoConstruction['field']
): Map<string, ReplayGuide> {
  const out = new Map<string, ReplayGuide>()
  for (const [id, g] of Object.entries(guides)) {
    if (g.type === 'circle') {
      out.set(id, { id, type: 'circle', c: g.c, r: g.r })
      continue
    }
    const ends = clipLine(g.p, g.q, field)
    if (ends) out.set(id, { id, type: 'line', a: ends[0], b: ends[1] })
  }
  return out
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-9

function sameGuide(a: ReplayGuide, b: ReplayGuide): boolean {
  if (a.type === 'circle' && b.type === 'circle')
    return near(a.r, b.r) && near(a.c[0], b.c[0]) && near(a.c[1], b.c[1])
  if (a.type === 'line' && b.type === 'line')
    return [0, 1].every((i) => near(a.a[i], b.a[i]) && near(a.b[i], b.b[i]))
  return false
}

const key = (p: GeoPosition) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`

function joints(shapes: readonly ResolvedShape[]): Map<string, GeoPosition> {
  const out = new Map<string, GeoPosition>()
  for (const shape of shapes) for (const p of shape.prims) out.set(key(p.a), p.a)
  return out
}

/** The new guides' times: staggered, each drawn a little longer than the gap between them. */
function timedGuides(added: readonly ReplayGuide[]): { timed: TimedGuide[]; end: number } {
  const n = added.length
  if (n === 0) return { timed: [], end: 0 }
  const stagger = n > 1 ? Math.min(STAGGER_MS, GUIDES_MS / n) : 0
  const length = n > 1 ? clamp(stagger * 2.5, MIN_GUIDE_MS, GUIDE_MS) : GUIDE_MS
  const timed = added.map((guide, i) => ({
    guide,
    start: i * stagger,
    end: i * stagger + length
  }))
  return { timed, end: (n - 1) * stagger + length }
}

/** The guides that stay, the new ones in the order they were made, and the ones gone or moved. */
function diffGuides(before: Map<string, ReplayGuide>, after: Map<string, ReplayGuide>) {
  const kept: ReplayGuide[] = []
  const added: ReplayGuide[] = []
  for (const [id, guide] of after) {
    const was = before.get(id)
    if (was && sameGuide(was, guide)) kept.push(guide)
    else added.push(guide)
  }
  const removed = [...before.values()].filter((guide) => {
    const now = after.get(guide.id)
    return !now || !sameGuide(guide, now)
  })
  return { kept, added, removed }
}

function runsLength(list: readonly Run[]): number {
  let length = 0
  for (const run of list)
    for (const prims of run.outlines) for (const p of prims) length += primitiveLength(p)
  return length
}

/** How the change from `before` (none for a new logo) to `after` is replayed; null when nothing shows. */
export function planReplay(
  before: GeoConstruction | undefined,
  after: GeoConstruction
): ReplayPlan | null {
  const old = before ? resolve(before) : null
  const next = resolve(after)
  const { kept, added, removed } = diffGuides(
    old && before ? drawnGuides(old.guides, before.field) : new Map(),
    drawnGuides(next.guides, after.field)
  )
  const markChanged = JSON.stringify(old?.shapes ?? []) !== JSON.stringify(next.shapes)
  if (added.length === 0 && removed.length === 0 && !markChanged) return null

  const guides = timedGuides(added)
  const oldJoints = joints(old?.shapes ?? [])
  const fresh = [...joints(next.shapes)].filter(([k]) => !oldJoints.has(k)).map(([, at]) => at)
  const points = fresh.map((at, i) => ({
    at,
    start: guides.end + (POINTS_MS * i) / Math.max(1, fresh.length)
  }))
  const traceStart = guides.end + (fresh.length > 0 ? POINTS_MS : 0)
  const afterRuns = runs(next.shapes)
  const [x0, y0, x1, y1] = after.field
  const size = Math.max(x1 - x0, y1 - y0)
  const outline = runsLength(afterRuns)
  const traceMs = markChanged ? clamp((TRACE_MS_PER_SIZE * outline) / size, ...TRACE_MS) : 0
  const traceEnd = traceStart + traceMs
  const fillEnd = traceEnd + (markChanged ? FILL_MS : 0)
  const total = fillEnd + HOLD_MS
  const k = Math.min(1, REPLAY_MAX_MS / total)
  return {
    field: after.field,
    kept,
    added: guides.timed.map((t) => ({ ...t, start: t.start * k, end: t.end * k })),
    removed,
    points: points.map((p) => ({ ...p, start: p.start * k })),
    before: old ? runs(old.shapes) : [],
    after: afterRuns,
    markChanged,
    fadeEnd: FADE_MS * k,
    traceStart: traceStart * k,
    traceEnd: traceEnd * k,
    fillEnd: fillEnd * k,
    total: total * k
  }
}
