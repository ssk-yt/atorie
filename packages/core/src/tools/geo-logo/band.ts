import * as v from 'valibot'

import { BAND_SIDES, BAND_TAPERS, BandError, bandPath } from '#core/geo-logo/band'
import { defineTool, toolNumber } from '#core/tools/schema'

export const geoBand = defineTool({
  name: 'geo_band',
  description:
    'A band of constant width along an open curve, optionally narrowing smoothly to a point at ' +
    'either end, as closed SVG path data of cubics (`d`), to paint as a white gap or a black ' +
    'stroke-like shape in a sketch. Each edge breaks where a taper begins, so a long band keeps its ' +
    'width and narrows only over taper_len at its ends. Changes nothing.',
  execution: { kind: 'sync', mutation: 'none' },
  input: v.strictObject({
    path: v.pipe(
      v.string(),
      v.minLength(1),
      v.maxLength(100_000),
      v.description(
        'One open curve: M x y followed by absolute C x1 y1 x2 y2 x y and/or L x y (no relative commands)'
      )
    ),
    width: toolNumber(v.pipe(v.number(), v.gtValue(0), v.description('The band’s width'))),
    taper: v.optional(
      v.pipe(v.picklist(BAND_TAPERS), v.description('Which ends narrow to a point (default none)')),
      'none'
    ),
    side: v.optional(
      v.pipe(
        v.picklist(BAND_SIDES),
        v.description(
          'center: the band straddles the curve (default); left/right: the curve is one edge and the ' +
            'band lies to its left/right, travelling from start to end as seen on screen (y down)'
        )
      ),
      'center'
    ),
    taper_len: v.optional(
      toolNumber(
        v.pipe(
          v.number(),
          v.minValue(0),
          v.maxValue(1),
          v.description(
            'The share of the curve’s length, 0 to 1, over which a tapered end narrows (default 0.35)'
          )
        )
      ),
      0.35
    )
  }),
  execute: (_figma, args) => {
    try {
      return bandPath(args.path, {
        width: args.width,
        taper: args.taper,
        side: args.side,
        taperLength: args.taper_len
      })
    } catch (error) {
      if (error instanceof BandError) return { error: error.message }
      throw error
    }
  }
})
