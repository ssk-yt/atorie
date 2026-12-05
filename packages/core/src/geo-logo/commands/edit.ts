import { omit } from 'es-toolkit/object'

import type { GeoGuide, GeoPoint, GeoShape } from '@open-pencil/scene-graph/geo-logo'

import { formatG } from '#core/geo-logo/format'

import { list, str, type Args } from './parse'
import { fail, numberOf, type Session, xy } from './session'
import { parsePath } from './shapes'

/* Editing (the prototype's `c_set`, `c_move`, `c_rm`, `c_order`, `c_ack`). */

/** A guide, point, or shape as `set` writes it: its values by key, validated whole when kept. */
type Values = Record<string, unknown>

type Setter = (s: Session, id: string, t: Values, key: string, value: string) => Values

const setPosition: Setter = (_s, id, t, k, value) => {
  const c = xy(value) ?? fail(`${k} wants x,y`)
  if (k === 'at') return { at: c }
  if (k === 'near' && 'at' in t) fail('a free point has no `near`; use at=x,y')
  if (k !== 'near' && !(k in t)) fail(`${id} has no ${k}`)
  return { ...t, [k]: c }
}

const setNumber: Setter = (_s, id, t, k, value) => {
  if (!(k in t)) fail(`${id} has no ${k}`)
  return { ...t, [k]: numberOf(value) ?? fail(`${k} wants a number`) }
}

const setAngle: Setter = (_s, _id, t, _k, value) => {
  const { p, q } = t
  if (t.type !== 'line' || !Array.isArray(p) || !Array.isArray(q))
    fail('angle applies to plain lines only')
  const [px, py] = p.map(Number)
  const length = Math.hypot(Number(q[0]) - px, Number(q[1]) - py)
  const r = ((numberOf(value) ?? fail('angle wants a number')) * Math.PI) / 180
  return { ...t, q: [px + length * Math.cos(r), py + length * Math.sin(r)] }
}

const setOp: Setter = (_s, _id, t, _k, value) => {
  if (value !== 'add' && value !== 'cut') fail('op must be add or cut')
  return { ...t, op: value }
}

const setPath: Setter = (s, id, t, _k, value) => {
  if ('copy' in t) fail(`${id} is a live copy; edit its original instead`)
  return { ...omit(t, ['circle']), path: parsePath(s, value) }
}

const SETTERS: Readonly<Record<string, Setter>> = {
  c: setPosition,
  p: setPosition,
  q: setPosition,
  near: setPosition,
  at: setPosition,
  r: setNumber,
  d: setNumber,
  angle: setAngle,
  op: setOp,
  path: setPath
}

/** `set ID key=value ...`: change a guide's, point's, or shape's values. */
export function set(s: Session, a: Args): string {
  const id = str(a, 'id') ?? ''
  const pairs = list(a, 'kv').map((pair) => {
    const eq = pair.indexOf('=')
    if (eq === -1) fail(`set wants key=value, got '${pair}'`)
    return [pair.slice(0, eq), pair.slice(eq + 1)] as const
  })
  const { guides, points } = s.doc
  const index = s.doc.shapes.findIndex((shape) => shape.id === id)
  const target: Values | undefined =
    (Object.hasOwn(guides, id) ? guides[id] : undefined) ??
    (Object.hasOwn(points, id) ? points[id] : undefined) ??
    s.doc.shapes.at(index === -1 ? s.doc.shapes.length : index)
  if (!target) fail(`nothing named ${id}`)
  let next = target
  for (const [k, value] of pairs) {
    const setter = Object.hasOwn(SETTERS, k) ? SETTERS[k] : undefined
    if (!setter) fail(`unknown key ${k}`)
    next = setter(s, id, next, k, value)
  }
  // Written back unchecked: the whole construction is validated before it is kept.
  if (Object.hasOwn(guides, id)) guides[id] = next as GeoGuide
  else if (Object.hasOwn(points, id)) points[id] = next as GeoPoint
  else s.doc.shapes[index] = next as GeoShape
  s.changed()
  return `${id} updated`
}

const MOVABLE = ['c', 'p', 'q', 'at', 'near'] as const

function moved(target: Values, dx: number, dy: number): Values {
  const out = { ...target }
  for (const k of MOVABLE) {
    const v = out[k]
    if (Array.isArray(v)) out[k] = [Number(v[0]) + dx, Number(v[1]) + dy]
  }
  return out
}

/** `move DX,DY ID ... | --all`: translate circles, lines, free points, and hints. */
export function move(s: Session, a: Args): string {
  const [dx, dy] = xy(str(a, 'delta') ?? '') ?? fail('move wants DX,DY first')
  const all = a.all === true
  const { guides, points } = s.doc
  const ids = all ? [...Object.keys(guides), ...Object.keys(points)] : list(a, 'ids')
  if (ids.length === 0) fail('name what to move, or pass --all')
  for (const id of ids) {
    if (Object.hasOwn(guides, id)) guides[id] = moved(guides[id], dx, dy) as GeoGuide
    else if (Object.hasOwn(points, id)) points[id] = moved(points[id], dx, dy) as GeoPoint
    else fail(`nothing movable named ${id} (shapes follow their points)`)
  }
  if (all) for (const ack of s.doc.acks ?? []) ack.at = [ack.at[0] + dx, ack.at[1] + dy]
  s.changed()
  return `moved ${ids.length} item(s) by ${formatG(dx)},${formatG(dy)}`
}

export function ack(s: Session, a: Args): string {
  const text = str(a, 'at') ?? ''
  const at = xy(text) ?? fail('ack wants x,y')
  s.doc.acks ??= []
  s.doc.acks.push({ at, note: list(a, 'note').join(' ') })
  s.changed()
  return `acknowledged thin part/gap near ${text}`
}

export function rm(s: Session, a: Args): string {
  const ids = list(a, 'ids')
  for (const id of ids) {
    if (Object.hasOwn(s.doc.guides, id)) s.doc.guides = omit(s.doc.guides, [id])
    else if (Object.hasOwn(s.doc.points, id)) s.doc.points = omit(s.doc.points, [id])
    else if (s.shape(id)) s.doc.shapes = s.doc.shapes.filter((shape) => shape.id !== id)
    else fail(`nothing named ${id}`)
  }
  s.changed()
  return `removed ${ids.join(' ')}`
}

export function order(s: Session, a: Args): string {
  const ids = list(a, 'ids')
  for (const id of ids) if (!s.shape(id)) fail(`no shape named ${id}`)
  const listed = new Set(ids)
  const last = [...listed].map((id) => s.shape(id)).filter((shape) => shape !== undefined)
  s.doc.shapes = [...s.doc.shapes.filter((shape) => !listed.has(shape.id)), ...last]
  s.changed()
  return `paint order: ${s.doc.shapes.map((shape) => `${shape.id}(${shape.op})`).join(' ')}`
}
