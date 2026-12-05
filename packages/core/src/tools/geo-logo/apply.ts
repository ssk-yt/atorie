import * as v from 'valibot'

import { applyCommands } from '#core/geo-logo/commands'
import { defineTool } from '#core/tools/schema'

import { counts, logoFrame, saveLogo } from './frame'

const COMMANDS_DESCRIPTION =
  'Construction commands, one per line (# starts a comment). Coordinates: x right, y DOWN; cw/ccw as ' +
  'seen on screen. POS is "x,y", a point ID, or "C@DEG" (the point on circle C at that angle: 0 right, ' +
  '90 bottom). Guides: circle ID POS R | circle ID POS --through POS | circle3 ID POS POS POS | ' +
  'line ID POS POS | line ID POS --angle DEG | offset ID G D (concentric circle R+D, or parallel line) | ' +
  'fillet ID G1 G2 R --near x,y (circle tangent to both) | tangent ID A B --near x,y (common tangent ' +
  'of two circles; A or B may be a point). Points: point ID G1 G2 --near x,y (intersection) | ' +
  'point ID G --near x,y (on G) | point ID x,y (free). Shapes, painted in order (add lays ink, cut ' +
  'removes all ink before it): shape ID --path "P1 g1:cw P2 g2 P3 - P4 g3:ccw" [--op add|cut] (POINT ' +
  'EDGE ... ; EDGE is a guide, arc or straight along it, or - for a plain segment; the last edge ' +
  'returns to P1; an arc without :cw/:ccw takes the shorter way) | shape ID --circle G | ' +
  'rect ID POS POS [--radius R] [--op add|cut]. Live copies: copy SHAPE... --mirror LINE | ' +
  '--rotate POS DEG [--times N] | --translate DX,DY [--times N] [--suffix S]. Editing: ' +
  'set ID key=value... (circle c= r=, line p= q= angle=, offset d=, fillet r= near=, tangent near=, ' +
  'point near= at=, shape op= path=) | move DX,DY ID... | move DX,DY --all | rm ID... | order ID... | ' +
  'ack x,y [NOTE]. offset, fillet, tangent, intersections and copies follow edits of what they are built on.'

export const geoApply = defineTool({
  name: 'geo_apply',
  description:
    "Change a logo frame's construction with commands, all or nothing: if a line fails nothing changes " +
    'and you get its number and why. Then the frame keeps the construction and its Mark and ' +
    'Construction are drawn again. Returns what each line made, the problems left (unresolved ' +
    'intersections, points off their guide), and how many arcs and lines the mark has.',
  execution: { kind: 'sync', mutation: 'document' },
  input: v.strictObject({
    frame_id: v.pipe(v.string(), v.description('The logo frame, from geo_new')),
    commands: v.pipe(
      v.string(),
      v.minLength(1),
      v.maxLength(200_000),
      v.description(COMMANDS_DESCRIPTION)
    )
  }),
  execute: (figma, args) => {
    const found = logoFrame(figma, args.frame_id)
    if ('error' in found) return found
    const applied = applyCommands(found.construction, args.commands)
    if (!applied.ok)
      return {
        error: applied.line ? `line ${applied.line}: ${applied.error}` : applied.error,
        line: applied.line,
        command: applied.command,
        changed: false
      }
    const resolved = saveLogo(found.graph, found.frame, applied.construction)
    return {
      results: applied.results,
      problems: resolved.problems,
      counts: counts(resolved)
    }
  }
})
