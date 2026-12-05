import type { GeoConstructionBody, GeoPosition } from '@open-pencil/scene-graph/geo-logo'

import { formatG } from './format'
import type { Circle } from './intersect'
import { problemPosition } from './locate'
import { primitiveLength, shapesBox, type Resolved } from './resolve'
import { thinFindings } from './thin'

/*
 * `geo_lint` (fork, docs/03 §1.6): a review of a construction, each finding at a place. Ported from
 * the prototype's `lint.py`; the thin-part check also catches a narrow gap between two separate
 * parts, which the prototype missed.
 */

export const LINT_KINDS = [
  'unresolved',
  'kink',
  'tiny-edge',
  'thin-part',
  'thin-gap',
  'near-miss',
  'off-module-radius',
  'off-module-centre',
  'free-point',
  'duplicate-point'
] as const

export type LintKind = (typeof LINT_KINDS)[number]

export interface LintFinding {
  kind: LintKind
  /** Where to look, in construction coordinates; null only when nothing it names resolves. */
  at: GeoPosition | null
  text: string
}

export interface LintReport {
  findings: LintFinding[]
  /** What to do about each kind found. */
  advice: Partial<Record<LintKind, string>>
  /** Kinds found too often to list (a traced outline), with how many. */
  omitted: Partial<Record<LintKind, number>>
  notes: string[]
  summary: {
    shapes: number
    arcs: number
    lines: number
    circles: number
    findings: number
  }
}

/** A joint turning more than this, and less than KINK_MAX, is an accident rather than a corner. */
const KINK_MIN = 0.5
const KINK_MAX = 25
/** Radii differing by less than this share almost agree. */
const NEAR = 0.04
/** Longer lists of one kind are counted, not listed. */
const LIST_LIMIT = 30

export const ADVICE: Record<LintKind, string> = {
  unresolved: 'fix these first; the outline is wrong until they are gone',
  kink:
    'almost-tangent joints read as mistakes. Make them truly tangent (rebuild one side with ' +
    '`fillet`/`tangent`) or turn them into a decisive corner (> 25 deg)',
  'tiny-edge': 'shorter than a quarter module; merge with a neighbour or enlarge',
  'thin-part': 'ink narrower than 2.5% of the mark vanishes at small sizes; thicken or remove',
  'thin-gap':
    'white gaps narrower than 2.5% of the mark close up at small sizes; widen or remove, or `ack` ' +
    'one that is intentional',
  'near-miss': 'almost equal but not quite; decide: make them equal, or clearly different',
  'off-module-radius':
    'not a multiple of a quarter module; fine when the radius is forced by tangency, otherwise snap it',
  'off-module-centre':
    'hand-placed circles whose centre is not on the quarter-module grid; snap them',
  'free-point':
    'outline vertices that are bare coordinates rather than constructed; fine for a deliberate ' +
    'polygon corner, but prefer intersections of guides',
  'duplicate-point': 'two IDs at the same place; reuse one'
}

const xy = (p: GeoPosition) => `${formatG(p[0], 4)},${formatG(p[1], 4)}`

class Findings {
  readonly list: LintFinding[] = []
  readonly omitted: Partial<Record<LintKind, number>> = {}
  readonly notes: string[] = []

  add(kind: LintKind, items: readonly Omit<LintFinding, 'kind'>[], limit = Infinity): void {
    if (items.length > limit) {
      this.omitted[kind] = items.length
      return
    }
    for (const item of items) this.list.push({ kind, ...item })
  }
}

/** Kinks and tiny edges, leaving out the tiny chamfer a trace leaves in every sharp corner. */
function joints(resolved: Resolved, unit: number, out: Findings): void {
  const kinks: Omit<LintFinding, 'kind'>[] = []
  const tiny: Omit<LintFinding, 'kind'>[] = []
  let tips = 0
  for (const shape of resolved.shapes) {
    const prims = shape.prims
    const n = prims.length
    const short = prims.map((p) => primitiveLength(p) < 0.25 * unit)
    const chamfer = short.map(
      (s, i) => s && Math.abs(prims[i].turn) + Math.abs(prims[(i + 1) % n].turn) > KINK_MAX
    )
    tips += chamfer.reduce((sum, c) => sum + (c ? 1 : 0), 0)
    for (const [i, p] of prims.entries()) {
      if (!p.frm) continue
      const turn = Math.abs(p.turn)
      const before = (i - 1 + n) % n
      if (KINK_MIN < turn && turn < KINK_MAX && !chamfer[i] && !chamfer[before])
        kinks.push({
          at: p.a,
          text: `${shape.id} at ${p.frm} (${xy(p.a)}), ${prims[before].on ?? '-'} -> ${p.on ?? '-'}: turns ${turn.toFixed(1)} deg`
        })
      if (short[i] && !chamfer[i])
        tiny.push({
          at: p.a,
          text: `${shape.id} edge from ${p.frm} (${xy(p.a)}) on ${p.on ?? '-'}: length ${formatG(primitiveLength(p), 3)}`
        })
    }
  }
  if (tips > 0)
    out.notes.push(
      `${tips} sharp tips/notches carry a tiny chamfer edge; counted as corners, not reported`
    )
  out.add('kink', kinks)
  out.add('tiny-edge', tiny)
}

const onQuarter = (value: number, unit: number) =>
  Math.abs((value / unit) * 4 - Math.round((value / unit) * 4)) <= 1e-3

/** Near-misses and off-module values among the circles the outline runs along. */
function circles(doc: GeoConstructionBody, resolved: Resolved, out: Findings): void {
  const unit = doc.unit
  const used: [string, Circle][] = []
  const seen = new Set<string>()
  for (const p of resolved.shapes.flatMap((shape) => shape.prims)) {
    if (!p.on || seen.has(p.on)) continue
    seen.add(p.on)
    const g = Object.hasOwn(resolved.guides, p.on) ? resolved.guides[p.on] : undefined
    if (g?.type === 'circle') used.push([p.on, g])
  }
  const near: Omit<LintFinding, 'kind'>[] = []
  for (const [a, [ia, ga]] of used.entries()) {
    for (const [ib, gb] of used.slice(a + 1)) {
      const mid: GeoPosition = [(ga.c[0] + gb.c[0]) / 2, (ga.c[1] + gb.c[1]) / 2]
      const share = Math.abs(ga.r - gb.r) / Math.max(ga.r, gb.r)
      if (share > 1e-6 && share < NEAR)
        near.push({
          at: mid,
          text: `radii of ${ia} (${formatG(ga.r, 4)}) and ${ib} (${formatG(gb.r, 4)}) differ by ${(share * 100).toFixed(1)}%`
        })
      for (const [axis, name] of [
        [0, 'x'],
        [1, 'y']
      ] as const) {
        const apart = Math.abs(ga.c[axis] - gb.c[axis])
        if (apart > 1e-6 && apart < 0.15 * unit)
          near.push({
            at: mid,
            text: `centres of ${ia} and ${ib} are ${formatG(apart, 3)} apart in ${name}`
          })
      }
    }
  }
  out.add('near-miss', near, LIST_LIMIT)
  out.add(
    'off-module-radius',
    used
      .filter(([, g]) => !onQuarter(g.r, unit))
      .map(([id, g]) => ({
        at: g.c,
        text: `${id}: r=${formatG(g.r, 4)} = ${formatG(g.r / unit, 3)} modules`
      })),
    LIST_LIMIT
  )
  out.add(
    'off-module-centre',
    used
      .filter(([id]) => doc.guides[id]?.type === 'circle')
      .filter(([, g]) => g.c.some((value) => !onQuarter(value, unit)))
      .map(([id, g]) => ({ at: g.c, text: `${id}: centre ${xy(g.c)}` })),
    LIST_LIMIT
  )
}

/** Outline vertices given as bare coordinates, and two IDs at one place. */
function points(doc: GeoConstructionBody, resolved: Resolved, out: Findings): void {
  const vertices = new Set<string>()
  for (const p of resolved.shapes.flatMap((shape) => shape.prims)) if (p.frm) vertices.add(p.frm)
  const free: Omit<LintFinding, 'kind'>[] = []
  for (const id of vertices) {
    const raw = Object.hasOwn(doc.points, id) ? doc.points[id] : undefined
    if (raw && 'at' in raw) free.push({ at: raw.at, text: `${id} at ${xy(raw.at)}` })
  }
  out.add('free-point', free, LIST_LIMIT)
  const named = Object.entries(resolved.points)
  const same: Omit<LintFinding, 'kind'>[] = []
  const close = 1e-6 * Math.max(1, doc.unit)
  for (const [i, [a, pa]] of named.entries()) {
    for (const [b, pb] of named.slice(i + 1)) {
      // A point on a mirror axis meets its own copy.
      if (Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) >= close) continue
      if (resolved.origin[a] === resolved.origin[b]) continue
      same.push({ at: pa, text: `${a} and ${b}` })
    }
  }
  out.add('duplicate-point', same.slice(0, LIST_LIMIT))
}

/** Review a resolved construction. */
export function lintConstruction(doc: GeoConstructionBody, resolved: Resolved): LintReport {
  const out = new Findings()
  out.add(
    'unresolved',
    resolved.problems.map((text) => ({
      at: problemPosition(text, doc, resolved),
      text
    }))
  )
  const box = shapesBox(resolved.shapes)
  if (box) {
    joints(resolved, doc.unit, out)
    const thin = thinFindings(resolved.shapes, box, doc.acks ?? [])
    out.add('thin-part', thin.parts)
    out.add('thin-gap', thin.gaps)
    if (thin.acknowledged > 0)
      out.notes.push(`${thin.acknowledged} thin part(s)/gap(s) acknowledged as intentional`)
    circles(doc, resolved, out)
    points(doc, resolved, out)
  } else {
    out.notes.push('no shapes yet: nothing else to review')
  }
  const prims = resolved.shapes.flatMap((shape) => shape.prims)
  const arcs = prims.filter((p) => p.type === 'arc')
  const advice: Partial<Record<LintKind, string>> = {}
  for (const kind of LINT_KINDS) {
    if (out.list.some((f) => f.kind === kind) || out.omitted[kind]) advice[kind] = ADVICE[kind]
  }
  return {
    findings: out.list,
    advice,
    omitted: out.omitted,
    notes: out.notes,
    summary: {
      shapes: resolved.shapes.length,
      arcs: arcs.length,
      lines: prims.length - arcs.length,
      circles: new Set(arcs.map((p) => p.on)).size,
      findings: out.list.length
    }
  }
}
