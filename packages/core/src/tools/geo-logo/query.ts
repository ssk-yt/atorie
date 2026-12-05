import * as v from 'valibot'

import { queryConstruction } from '#core/geo-logo/query'
import { resolve } from '#core/geo-logo/resolve'
import { markSVG } from '#core/geo-logo/svg'
import { defineTool } from '#core/tools/schema'

import { logoFrame } from './frame'

export const geoQuery = defineTool({
  name: 'geo_query',
  description:
    "Ask about a logo frame's construction without changing it, one query per line: show (every " +
    'guide, point and shape with resolved coordinates, and the problems), intersections G1 G2 (where ' +
    'two guides meet), fillets G1 G2 R (centres of the circles of radius R tangent to both, the ' +
    'solutions fillet --near picks from), tangents A B (the common tangents, as touch points).',
  execution: { kind: 'sync', mutation: 'none' },
  input: v.strictObject({
    frame_id: v.pipe(v.string(), v.description('The logo frame, from geo_new')),
    query: v.pipe(
      v.string(),
      v.minLength(1),
      v.maxLength(10_000),
      v.description('Queries, one per line')
    )
  }),
  execute: (figma, args) => {
    const found = logoFrame(figma, args.frame_id)
    if ('error' in found) return found
    const answered = queryConstruction(found.construction, args.query)
    if (!answered.ok)
      return {
        error: `line ${answered.line}: ${answered.error}`,
        line: answered.line,
        command: answered.command
      }
    return { results: answered.results }
  }
})

export const geoSVG = defineTool({
  name: 'geo_svg',
  description:
    'The mark of a logo frame as exact SVG: true circular arcs (A) and straight lines (L), which the ' +
    "canvas's vector layers only approximate with curves. Use it to hand over a file.",
  execution: { kind: 'sync', mutation: 'none' },
  input: v.strictObject({
    frame_id: v.pipe(v.string(), v.description('The logo frame, from geo_new')),
    view: v.optional(
      v.pipe(
        v.picklist(['field', 'mark']),
        v.description('field: the viewBox is the whole field (default); mark: tight around the ink')
      )
    ),
    fill: v.optional(
      v.pipe(v.string(), v.regex(/^#[0-9a-fA-F]{3,8}$/), v.description('Ink colour (hex)'))
    )
  }),
  execute: (figma, args) => {
    const found = logoFrame(figma, args.frame_id)
    if ('error' in found) return found
    const svg = markSVG(found.construction, resolve(found.construction), args.view, args.fill)
    if (!svg) return { error: 'The construction has no ink yet: add a shape with geo_apply' }
    return { svg }
  }
})
