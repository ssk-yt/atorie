import { omit } from 'es-toolkit/object'

import type { GeoGuide, GeoPoint } from '@open-pencil/scene-graph/geo-logo'

import { formatG, formatPosition } from '#core/geo-logo/format'
import { circleThrough, filletCentres, type Guide } from '#core/geo-logo/intersect'

import { num, str, type Args } from './parse'
import { fail, type Session, xy } from './session'

/* Guides and points (the prototype's `c_circle` … `c_point`); each returns the line it prints. */

const describe = (g: Guide) =>
  g.type === 'circle'
    ? `circle centre ${formatPosition(g.c)} r=${formatG(g.r)}`
    : `line through ${formatPosition(g.p)} and ${formatPosition(g.q)}`

export function circle(s: Session, a: Args): string {
  const c = s.coord(str(a, 'centre') ?? '')
  const through = str(a, 'through')
  const given = num(a, 'r')
  let r: number
  if (through) {
    const t = s.coord(through)
    r = Math.hypot(t[0] - c[0], t[1] - c[1])
  } else if (given !== undefined) {
    r = given
  } else {
    return fail('circle needs a radius or --through POS')
  }
  if (r <= 0) fail('radius must be positive')
  const id = s.fresh(str(a, 'id') ?? '')
  s.doc.guides[id] = { type: 'circle', c, r }
  s.changed()
  return `${id}: circle centre ${formatPosition(c)} r=${formatG(r)}`
}

export function circle3(s: Session, a: Args): string {
  const made = circleThrough(
    s.coord(str(a, 'a') ?? ''),
    s.coord(str(a, 'b') ?? ''),
    s.coord(str(a, 'c') ?? '')
  )
  if (!made) fail('the three points are collinear')
  const id = s.fresh(str(a, 'id') ?? '')
  s.doc.guides[id] = { type: 'circle', c: made.c, r: made.r }
  s.changed()
  return `${id}: circle centre ${formatPosition(made.c)} r=${formatG(made.r, 4)}`
}

export function line(s: Session, a: Args): string {
  const p = s.coord(str(a, 'a') ?? '')
  const angle = num(a, 'angle')
  const second = str(a, 'b')
  let q: [number, number]
  if (angle !== undefined) {
    const t = (angle * Math.PI) / 180
    q = [p[0] + Math.cos(t), p[1] + Math.sin(t)]
  } else if (second) {
    q = s.coord(second)
  } else {
    return fail('line needs a second point or --angle')
  }
  if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-9) fail('the two points coincide')
  const id = s.fresh(str(a, 'id') ?? '')
  s.doc.guides[id] = { type: 'line', p, q }
  s.changed()
  return `${id}: line through ${formatPosition(p)} and ${formatPosition(q)}`
}

/** A derived guide, kept only when it resolves. */
function derived(s: Session, id: string, raw: GeoGuide, say: (g: Guide) => string): string {
  s.doc.guides[s.fresh(id)] = raw
  s.changed()
  const g = Object.hasOwn(s.res.guides, id) ? s.res.guides[id] : undefined
  if (!g) {
    const message = s.res.problems.filter((p) => p.includes(`guide ${id}:`)).join('; ')
    s.doc.guides = omit(s.doc.guides, [id])
    s.changed()
    return fail(message || `${id} could not be constructed`)
  }
  return `${id}: ${say(g)}`
}

function near(a: Args): [number, number] | undefined {
  const text = str(a, 'near')
  if (text === undefined) return undefined
  return xy(text) ?? fail('--near wants x,y')
}

export function offset(s: Session, a: Args): string {
  const g = str(a, 'g') ?? ''
  const d = num(a, 'd') ?? 0
  s.guide(g)
  return derived(
    s,
    str(a, 'id') ?? '',
    { type: 'offset', g, d },
    (made) => `${describe(made)}, offset ${formatG(d)} from ${g}`
  )
}

export function fillet(s: Session, a: Args): string {
  const g1 = str(a, 'g1') ?? ''
  const g2 = str(a, 'g2') ?? ''
  const r = num(a, 'r') ?? 0
  if (r <= 0) fail('radius must be positive')
  const centres = filletCentres(s.guide(g1), s.guide(g2), r)
  const hint = near(a)
  const raw: GeoGuide = { type: 'fillet', g1, g2, r, ...(hint && { near: hint }) }
  return derived(
    s,
    str(a, 'id') ?? '',
    raw,
    (made) =>
      `${describe(made)}, tangent to ${g1} and ${g2}; ${centres.length} solutions, centres: ` +
      centres.map(formatPosition).join(' ')
  )
}

export function tangent(s: Session, a: Args): string {
  const g1 = str(a, 'g1') ?? ''
  const g2 = str(a, 'g2') ?? ''
  for (const ref of [g1, g2]) {
    if (!Object.hasOwn(s.doc.guides, ref) && !Object.hasOwn(s.doc.points, ref))
      fail(`${ref} is neither a circle guide nor a point ID`)
  }
  const hint = near(a)
  const raw: GeoGuide = { type: 'tangent', g1, g2, ...(hint && { near: hint }) }
  return derived(s, str(a, 'id') ?? '', raw, (made) => {
    const touch = made.type === 'line' ? made.touch : undefined
    return touch
      ? `line touching ${g1} at ${formatPosition(touch[0])} and ${g2} at ${formatPosition(touch[1])}`
      : describe(made)
  })
}

export function point(s: Session, a: Args): string {
  const id = s.fresh(str(a, 'id') ?? '')
  const g1 = str(a, 'g1') ?? ''
  const g2 = str(a, 'g2')
  const at = xy(g1)
  let raw: GeoPoint
  if (g2 === undefined && at) {
    raw = { at }
  } else if (g2 === undefined) {
    s.guide(g1)
    const hint = near(a)
    if (!hint) fail('a point on a single guide needs --near x,y')
    raw = { on: g1, near: hint }
  } else {
    s.guide(g1)
    s.guide(g2)
    const hint = near(a)
    raw = { a: g1, b: g2, ...(hint && { near: hint }) }
  }
  s.doc.points[id] = raw
  s.changed()
  const p = Object.hasOwn(s.res.points, id) ? s.res.points[id] : undefined
  return p ? `${id}: ${formatPosition(p)}` : `${id}: unresolved`
}
