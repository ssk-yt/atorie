import * as v from 'valibot'

import { parseColor } from '@open-pencil/scene-graph/color'
import type { GeoConstruction } from '@open-pencil/scene-graph/geo-logo'

import { graphOf } from '#core/figma-api/graph'
import { prepareSlotInsertion } from '#core/figma-api/slots'
import {
  defineTool,
  layoutLength,
  nodeNotFound,
  positionInputs,
  toolNumber
} from '#core/tools/schema'

import { saveLogo } from './frame'

export const geoNew = defineTool({
  name: 'geo_new',
  description:
    'Make a logo frame for a mark built only from circular arcs and straight lines (lettermarks, ' +
    'monograms, app icons, abstract symbols). The frame keeps the construction that geo_apply ' +
    'edits; its children Mark (the ink) and Construction (the guides) are drawn from it. ' +
    'Construction coordinates run over the field, x right and y down, mapped onto the whole frame.',
  execution: { kind: 'sync', mutation: 'document' },
  input: v.strictObject({
    name: v.optional(
      v.pipe(v.string(), v.minLength(1), v.maxLength(200), v.description('Frame name'))
    ),
    ...positionInputs,
    size: v.optional(
      layoutLength('Frame width in pixels; the height follows the field (default 400)', 16)
    ),
    field: v.optional(
      v.pipe(
        v.tuple([v.number(), v.number(), v.number(), v.number()]),
        v.description(
          'Construction coordinates the frame shows, [x0, y0, x1, y1] with x1 > x0 and y1 > y0 (default [0, 0, 100, 100])'
        )
      )
    ),
    unit: v.optional(
      toolNumber(
        v.pipe(
          v.number(),
          v.gtValue(0),
          v.description(
            'The module: the grid step lint measures tiny and off-module values against (default 1)'
          )
        )
      )
    ),
    parent_id: v.optional(v.pipe(v.string(), v.description('Parent node ID to nest inside')))
  }),
  execute: (figma, args) => {
    const parent = args.parent_id ? figma.getNodeById(args.parent_id) : null
    if (args.parent_id && !parent) return nodeNotFound(args.parent_id)
    if (parent) prepareSlotInsertion(graphOf(figma), parent.id, 'geo_new')
    const field = args.field ?? [0, 0, 100, 100]
    if (!field.every(Number.isFinite) || field[2] <= field[0] || field[3] <= field[1])
      return {
        error: `field must run right and down from its start, as [0, 0, 100, 100]; got [${field.join(', ')}]`
      }
    const width = args.size ?? 400
    const height = (width * (field[3] - field[1])) / (field[2] - field[0])
    const frame = figma.createFrame()
    frame.name = args.name ?? 'Logo'
    frame.x = args.x
    frame.y = args.y
    frame.resize(width, height)
    if (parent) parent.appendChild(frame)
    const graph = graphOf(figma)
    graph.updateNode(frame.id, {
      fills: [{ type: 'SOLID', color: parseColor('#FFFFFF'), opacity: 1, visible: true }],
      clipsContent: true
    })
    const construction: GeoConstruction = {
      version: 1,
      field,
      unit: args.unit ?? 1,
      guides: {},
      points: {},
      shapes: []
    }
    const node = graph.getNode(frame.id)
    if (!node) return { error: 'The frame could not be created' }
    saveLogo(graph, node, construction)
    return {
      id: frame.id,
      name: frame.name,
      field,
      unit: construction.unit,
      scale: width / (field[2] - field[0])
    }
  }
})
