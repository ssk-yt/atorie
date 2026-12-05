import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import {
  readGeoConstruction,
  withGeoConstruction,
  type GeoConstruction
} from '@open-pencil/scene-graph/geo-logo'

import type { FigmaAPI } from '#core/figma-api'
import { graphOf } from '#core/figma-api/graph'
import { resolve, type Resolved } from '#core/geo-logo/resolve'

import { redrawLogo } from './canvas'

/* A logo frame and the construction it keeps (fork, docs/04 §1.9). */

export interface LogoFrame {
  graph: SceneGraph
  frame: SceneNode
  construction: GeoConstruction
}

/** The logo frame `id` names, or why it is not one. */
export function logoFrame(figma: FigmaAPI, id: string): LogoFrame | { error: string } {
  const graph = graphOf(figma)
  const frame = graph.getNode(id)
  if (!frame) return { error: `Node "${id}" not found` }
  const construction = readGeoConstruction(frame)
  if (!construction)
    return {
      error: `Node "${id}" (${frame.name}) is not a logo frame; make one with geo_new`
    }
  return { graph, frame, construction }
}

/** How many shapes, arcs, and straight lines the mark has. */
export function counts(resolved: Resolved) {
  const prims = resolved.shapes.flatMap((shape) => shape.prims)
  return {
    shapes: resolved.shapes.length,
    arcs: prims.filter((p) => p.type === 'arc').length,
    lines: prims.filter((p) => p.type === 'line').length
  }
}

/** Keep `construction` on the frame and draw the frame again from it. */
export function saveLogo(
  graph: SceneGraph,
  frame: SceneNode,
  construction: GeoConstruction
): Resolved {
  graph.updateNode(frame.id, { pluginData: withGeoConstruction(frame, construction) })
  const resolved = resolve(construction)
  const current = graph.getNode(frame.id) ?? frame
  redrawLogo(graph, current, construction, resolved)
  return resolved
}
