import type { GeoConstructionBody, GeoPosition } from '@open-pencil/scene-graph/geo-logo'

import type { Resolved } from './resolve'

/*
 * Where an unresolved problem is (fork, docs/03 §1.6), so `geo_lint` gives every finding a place:
 * the resolved position of what the problem names, or failing that the position its definition
 * was given (a point's `near`, a circle's centre).
 */

const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined

/** How deep a chain of derived guides and points is followed back. */
const DEPTH = 16

function guidePosition(
  id: string,
  doc: GeoConstructionBody,
  resolved: Resolved,
  depth = 0
): GeoPosition | null {
  const g = own(resolved.guides, id)
  if (g) return g.type === 'circle' ? g.c : g.p
  const raw = own(doc.guides, id)
  if (!raw || depth > DEPTH) return null
  switch (raw.type) {
    case 'circle':
      return raw.c
    case 'line':
      return raw.p
    case 'offset':
      return guidePosition(raw.g, doc, resolved, depth + 1)
    case 'xf':
      return guidePosition(raw.src, doc, resolved, depth + 1)
    default:
      // fillet and tangent: where the circle or line was asked to be, else what it is built on.
      return (
        raw.near ??
        guidePosition(raw.g1, doc, resolved, depth + 1) ??
        guidePosition(raw.g2, doc, resolved, depth + 1)
      )
  }
}

function pointPosition(
  id: string,
  doc: GeoConstructionBody,
  resolved: Resolved,
  depth = 0
): GeoPosition | null {
  const p = own(resolved.points, id)
  if (p) return p
  const raw = own(doc.points, id)
  if (!raw || depth > DEPTH) return null
  if ('at' in raw) return raw.at
  if ('src' in raw) return pointPosition(raw.src, doc, resolved, depth + 1)
  if ('on' in raw) return raw.near
  return (
    raw.near ??
    guidePosition(raw.a, doc, resolved, depth + 1) ??
    guidePosition(raw.b, doc, resolved, depth + 1)
  )
}

function shapePosition(id: string, doc: GeoConstructionBody, resolved: Resolved) {
  for (const shape of doc.shapes) {
    if (shape.id !== id) continue
    if ('path' in shape) {
      for (const [pid] of shape.path) {
        const p = pointPosition(pid, doc, resolved)
        if (p) return p
      }
    }
    if ('circle' in shape) return guidePosition(shape.circle, doc, resolved)
    if ('copy' in shape) return shapePosition(shape.copy.of, doc, resolved)
  }
  return null
}

/** The place a problem from `resolve` is about, or null when nothing it names has one. */
export function problemPosition(
  text: string,
  doc: GeoConstructionBody,
  resolved: Resolved
): GeoPosition | null {
  const named = /^(guide|point|shape) ([^:\s]+):/.exec(text)
  if (!named) return null
  const [, what, id] = named
  if (what === 'guide') return guidePosition(id, doc, resolved)
  if (what === 'point') return pointPosition(id, doc, resolved)
  const offGuide = /point (\S+) is not on/.exec(text)
  const edge = /edge (\S+)->(\S+) refers/.exec(text)
  const circle = /: (\S+) is not a circle guide/.exec(text)
  return (
    (offGuide && pointPosition(offGuide[1], doc, resolved)) ??
    (edge && (pointPosition(edge[1], doc, resolved) ?? pointPosition(edge[2], doc, resolved))) ??
    (circle && guidePosition(circle[1], doc, resolved)) ??
    shapePosition(id, doc, resolved)
  )
}
