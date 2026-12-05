import { compact } from 'es-toolkit/array'

import type {
  GeoPathEntry,
  GeoPosition,
  GeoShape,
  GeoTransform
} from '@open-pencil/scene-graph/geo-logo'

import { formatG } from '#core/geo-logo/format'

import { list, num, str, type Args } from './parse'
import { fail, numberOf, type Session, xy } from './session'

/* Shapes, rectangles, and live copies (the prototype's `c_shape`, `c_rect`, `c_copy`). */

type Op = 'add' | 'cut'

const opOf = (a: Args): Op => (str(a, 'op') === 'cut' ? 'cut' : 'add')

/** `P1 g1:cw P2 - P3 g2 ...`: points and the edges leaving them, the last returning to P1. */
export function parsePath(s: Session, text: string): GeoPathEntry[] {
  const words = compact(text.split(/\s+/))
  if (words.length < 4 || words.length % 2)
    fail('path must alternate POINT EDGE POINT EDGE ... (even number of tokens, at least 2 edges)')
  const path: GeoPathEntry[] = []
  for (let i = 0; i < words.length; i += 2) {
    const pid = words[i]
    const [gid, direction = ''] = words[i + 1].split(/:(.*)/s, 2)
    if (!Object.hasOwn(s.doc.points, pid)) fail(`path: no point named ${pid}`)
    if (gid !== '-' && !Object.hasOwn(s.doc.guides, gid)) fail(`path: no guide named ${gid}`)
    if (direction !== '' && direction !== 'cw' && direction !== 'ccw')
      fail(`path: direction must be cw or ccw, got '${direction}'`)
    path.push([pid, gid === '-' ? null : gid, direction === '' ? null : direction])
  }
  return path
}

export function shape(s: Session, a: Args): string {
  const id = s.fresh(str(a, 'id') ?? '')
  const op = opOf(a)
  const disc = str(a, 'circle')
  const path = str(a, 'path')
  let made: GeoShape
  if (disc) {
    if (s.guide(disc).type !== 'circle') fail(`${disc} is not a circle`)
    made = { id, op, circle: disc }
  } else if (path) {
    made = { id, op, path: parsePath(s, path) }
  } else {
    return fail('shape needs --path or --circle')
  }
  s.doc.shapes.push(made)
  s.changed()
  const resolved = s.res.shapes.find((r) => r.id === id)
  return `${id}: ${op}, ${resolved?.prims.length ?? 0} edges`
}

type Corner = [string, string, string, GeoPosition]

/** A plain rectangle's corners, where its edges meet, and its outline. */
function squarePath(s: Session, i: string, [x0, y0, x1, y1]: number[]): GeoPathEntry[] {
  const corners: Corner[] = [
    ['_p1', '_l', '_t', [x0, y0]],
    ['_p2', '_t', '_r', [x1, y0]],
    ['_p3', '_r', '_b', [x1, y1]],
    ['_p4', '_b', '_l', [x0, y1]]
  ]
  for (const [pk, g1, g2, near] of corners) s.doc.points[i + pk] = { a: i + g1, b: i + g2, near }
  return [
    [`${i}_p1`, `${i}_t`, null],
    [`${i}_p2`, `${i}_r`, null],
    [`${i}_p3`, `${i}_b`, null],
    [`${i}_p4`, `${i}_l`, null]
  ]
}

/** A rounded rectangle's corner circles, where they touch the edges, and its outline. */
function roundedPath(s: Session, i: string, [x0, y0, x1, y1]: number[], r: number): GeoPathEntry[] {
  const centres: [string, GeoPosition][] = [
    ['_c1', [x0 + r, y0 + r]],
    ['_c2', [x1 - r, y0 + r]],
    ['_c3', [x1 - r, y1 - r]],
    ['_c4', [x0 + r, y1 - r]]
  ]
  for (const [k, c] of centres) s.doc.guides[i + k] = { type: 'circle', c, r }
  const touches: Corner[] = [
    ['_a1', '_t', '_c1', [x0 + r, y0]],
    ['_a2', '_t', '_c2', [x1 - r, y0]],
    ['_a3', '_r', '_c2', [x1, y0 + r]],
    ['_a4', '_r', '_c3', [x1, y1 - r]],
    ['_a5', '_b', '_c3', [x1 - r, y1]],
    ['_a6', '_b', '_c4', [x0 + r, y1]],
    ['_a7', '_l', '_c4', [x0, y1 - r]],
    ['_a8', '_l', '_c1', [x0, y0 + r]]
  ]
  const flatW = x1 - x0 - 2 * r < 1e-9
  const flatH = y1 - y0 - 2 * r < 1e-9
  const path: GeoPathEntry[] = []
  for (const [n, [pk, g1, g2, near]] of touches.entries()) {
    const edge = ['_t', '_c2', '_r', '_c3', '_b', '_c4', '_l', '_c1'][n]
    // A capsule's straight edges along its short side have no length.
    const flat =
      ((edge === '_t' || edge === '_b') && flatW) || ((edge === '_r' || edge === '_l') && flatH)
    if (flat) continue
    s.doc.points[i + pk] = { a: i + g1, b: i + g2, near }
    path.push([i + pk, i + edge, edge.startsWith('_c') ? 'cw' : null])
  }
  return path
}

/** A rectangle, or a rounded one, built as edge guides, corner circles, points, and one shape. */
export function rect(s: Session, a: Args): string {
  const [ax, ay] = s.coord(str(a, 'a') ?? '')
  const [bx, by] = s.coord(str(a, 'b') ?? '')
  const box = [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)]
  const [x0, y0, x1, y1] = box
  const r = num(a, 'radius') ?? 0
  if (r * 2 > Math.min(x1 - x0, y1 - y0)) fail('radius larger than half the shorter side')
  const i = str(a, 'id') ?? ''
  const rounded = r > 0
  const corners = rounded
    ? [1, 2, 3, 4, 5, 6, 7, 8].map((k) => `_a${k}`)
    : ['_p1', '_p2', '_p3', '_p4']
  for (const k of ['_t', '_b', '_l', '_r', '_c1', '_c2', '_c3', '_c4', ...corners]) s.fresh(i + k)
  s.fresh(i)
  const G = s.doc.guides
  G[`${i}_t`] = { type: 'line', p: [x0, y0], q: [x1, y0] }
  G[`${i}_r`] = { type: 'line', p: [x1, y0], q: [x1, y1] }
  G[`${i}_b`] = { type: 'line', p: [x1, y1], q: [x0, y1] }
  G[`${i}_l`] = { type: 'line', p: [x0, y1], q: [x0, y0] }
  const path = rounded ? roundedPath(s, i, box, r) : squarePath(s, i, box)
  const op = opOf(a)
  s.doc.shapes.push({ id: i, op, path })
  s.changed()
  const size = `${formatG(x1 - x0)} x ${formatG(y1 - y0)}`
  return rounded
    ? `${i}: rounded rectangle ${size}, radius ${formatG(r)} (${op}); guides ${i}_t/_r/_b/_l, corners ${i}_c1.._c4`
    : `${i}: rectangle ${size} (${op}); guides ${i}_t/_r/_b/_l`
}

interface CopyJob {
  xf: GeoTransform
  suffix: string
  flip: boolean
}

/** The copies one `copy` makes: one mirror, or N-1 steps of a rotation or a move. */
function copyJobs(s: Session, a: Args): CopyJob[] {
  const mirror = str(a, 'mirror')
  const rotate = list(a, 'rotate')
  const translate = str(a, 'translate')
  const times = num(a, 'times') ?? 2
  const suffix = str(a, 'suffix')
  if (compact([mirror, rotate.length > 0, translate]).length !== 1)
    fail('copy needs exactly one of --mirror LINE, --rotate POS DEG or --translate DX,DY')
  if (times < 1) fail('--times must be at least 1')
  const steps = Array.from({ length: times - 1 }, (_, k) => k + 1)
  if (mirror) {
    if (s.guide(mirror).type !== 'line') fail(`${mirror} is not a line`)
    return [{ xf: { kind: 'mirror', about: mirror }, suffix: suffix ?? '_m', flip: true }]
  }
  if (rotate.length > 0) {
    const [pos, degText] = rotate
    const deg = numberOf(degText) ?? fail(`--rotate wants POS DEG, got '${degText}'`)
    const centre = Object.hasOwn(s.doc.points, pos) ? { about: pos } : { c: s.coord(pos) }
    return steps.map((k) => ({
      xf: { kind: 'rotate', deg: deg * k, ...centre },
      suffix: `${suffix ?? '_r'}${k}`,
      flip: false
    }))
  }
  const [dx, dy] = xy(translate ?? '') ?? fail('--translate wants DX,DY')
  return steps.map((k) => ({
    xf: { kind: 'translate', d: [dx * k, dy * k] },
    suffix: `${suffix ?? '_t'}${k}`,
    flip: false
  }))
}

/** Live mirrored, rotated, or moved copies of shapes. */
export function copy(s: Session, a: Args): string {
  const shapes = list(a, 'shapes')
  for (const sid of shapes) if (!s.shape(sid)) fail(`no shape named ${sid}`)
  const made: string[] = []
  for (const job of copyJobs(s, a)) {
    for (const sid of shapes) {
      const nid = sid + job.suffix
      if (s.ids().has(nid)) fail(`${nid} already exists; pass another --suffix`)
      const op = s.shape(sid)?.op ?? 'add'
      s.doc.shapes.push({ id: nid, op, copy: { of: sid, ...job } })
      made.push(nid)
    }
  }
  s.changed()
  return `made ${made.join(' ')} (live: they follow every edit of the originals, path edits included)`
}
