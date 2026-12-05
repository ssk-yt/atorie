import { fromUint8Array } from 'js-base64'
import * as v from 'valibot'

import { lintConstruction } from '#core/geo-logo/lint'
import { PREVIEW_LAYOUT, previewSheet } from '#core/geo-logo/preview'
import { resolve } from '#core/geo-logo/resolve'
import { defineTool } from '#core/tools/schema'

import { logoFrame } from './frame'

const frameInputSchema = v.pipe(v.string(), v.description('The logo frame, from geo_new'))

export const geoLint = defineTool({
  name: 'geo_lint',
  description:
    "Review a logo frame's construction. Findings, each with a kind, the place to look (`at`, in " +
    'construction coordinates) and a line naming the IDs involved: unresolved geometry; kinks (joints ' +
    'turning ' +
    '0.5–25 deg, which read as mistakes; the tiny chamfer a trace leaves in a sharp tip counts as a ' +
    'corner); tiny edges (under a quarter module); thin parts and thin gaps (under 2.5% of the mark, ' +
    'which vanish or close at small sizes; `ack x,y` in geo_apply accepts one as intentional); ' +
    'near-misses (radii within 4%, centres within 0.15 module); radii and hand-placed centres off ' +
    'the quarter-module grid; free points; two IDs at one place. `advice` says what to do about each ' +
    'kind found; kinds too frequent to list (a traced outline) are only counted in `omitted`.',
  execution: { kind: 'sync', mutation: 'none' },
  input: v.strictObject({ frame_id: frameInputSchema }),
  execute: (figma, args) => {
    const found = logoFrame(figma, args.frame_id)
    if ('error' in found) return found
    return lintConstruction(found.construction, resolve(found.construction))
  }
})

export const geoPreview = defineTool({
  name: 'geo_preview',
  description:
    'One image to judge a logo frame’s mark by, drawn from its construction: ' +
    PREVIEW_LAYOUT +
    '. Look at it after each round of changes: whether the mark still reads at 24px, whether gaps ' +
    'close up, how the negative space looks reversed, how it sits on an icon tile.',
  execution: { kind: 'sync', mutation: 'none' },
  exposure: { webmcp: false },
  input: v.strictObject({
    frame_id: frameInputSchema,
    tile: v.optional(
      v.pipe(
        v.picklist(['fit', 'field']),
        v.description(
          'fit: the mark is fitted to each icon tile with a margin (default); field: the ' +
            "construction's field is the tile, so the mark keeps the size and place it was drawn at " +
            '(for real icon work)'
        )
      )
    )
  }),
  execute: (figma, args) => {
    if (!figma.rasterCodec) return { error: 'Image preview is not available in this environment' }
    const found = logoFrame(figma, args.frame_id)
    if ('error' in found) return found
    const sheet = previewSheet(found.construction, resolve(found.construction), args.tile)
    if (!sheet)
      return {
        error: 'The construction has no ink yet: add a shape with geo_apply'
      }
    const png = figma.rasterCodec.encodePNG(sheet)
    if (!png) return { error: 'The preview could not be encoded' }
    return {
      mimeType: 'image/png',
      base64: fromUint8Array(png),
      byteLength: png.length,
      width: sheet.width,
      height: sheet.height
    }
  }
})
