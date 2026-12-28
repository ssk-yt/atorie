import { isEqual, pick, uniq } from 'es-toolkit'

import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import { textCacheInvalidationChanges } from '@open-pencil/scene-graph/text/picture'

import type { RenderLayer } from '#core/canvas/renderer/pipeline'
import type { SkiaRenderer } from '#core/canvas/renderer/skia'

import { withLeavingLayers, type LeavingLayer } from './leaving'
import type { PlayedValues } from './values'

/**
 * Runs `run` with the layers showing `values`, and `leaving` still there, and puts back what the
 * document holds right after. `run` must not await: nothing else may read or write the document meanwhile, so an edit, a save, or a
 * collaborator only ever meets the document as it is.
 */
export function withPlayedValues<T>(
  graph: SceneGraph,
  values: PlayedValues,
  leaving: readonly LeavingLayer[],
  run: () => T
): T {
  return withLeavingLayers(graph, leaving, () => withValues(graph, values, run))
}

function withValues<T>(graph: SceneGraph, values: PlayedValues, run: () => T): T {
  const held: [SceneNode, Partial<SceneNode>][] = []
  for (const [id, played] of values) {
    const node = graph.getNode(id)
    if (!node) continue
    const shown =
      node.type === 'TEXT' ? { ...textCacheInvalidationChanges(node, played), ...played } : played
    held.push([node, pick(node, Object.keys(shown) as (keyof SceneNode)[])])
    Object.assign(node, shown)
  }
  if (held.length > 0) graph.clearAbsPosCache()
  try {
    return run()
  } finally {
    for (const [node, fields] of held) Object.assign(node, fields)
    if (held.length > 0) graph.clearAbsPosCache()
  }
}

/**
 * Draws a frame with the edit being played (`r.feedback.played`) in place, drawing again only the
 * layers that show something else than in this renderer's last frame, those done included.
 */
export function drawPlayed(
  r: SkiaRenderer,
  graph: SceneGraph,
  layer: RenderLayer,
  draw: () => void
): void {
  const { played, drawnPlayed, leaving, drawnLeaving } = r.feedback
  if (played.size + drawnPlayed.size + leaving.length + drawnLeaving.length === 0) {
    draw()
    return
  }
  const moved = uniq([...played.keys(), ...drawnPlayed.keys()]).filter(
    (id) => !isEqual(played.get(id), drawnPlayed.get(id))
  )
  const forget = () => {
    for (const id of moved) r.invalidateNodePicture(id)
  }
  const came = leaving.filter((layer) => !drawnLeaving.includes(layer))
  const gone = drawnLeaving.filter((layer) => !leaving.includes(layer))
  withPlayedValues(graph, played, leaving, () => {
    forget()
    // A draft's next step comes under the ids of the last one, with other content.
    for (const { layers } of gone) for (const { id } of layers) r.invalidateNodePicture(id)
    if (layer !== 'overlays') {
      for (const { layers, parentId } of [...came, ...gone]) {
        r.tiledScene.invalidateStructure(layers[0].id, parentId)
      }
    }
    // Overlays are drawn whole each frame; only the scene keeps tiles.
    if (layer !== 'overlays') for (const id of moved) r.tiledScene.invalidateNode(id, graph)
    draw()
  })
  // What the frame measured of these layers is not what the document holds.
  forget()
  for (const { layers } of gone) for (const { id } of layers) r.invalidateNodePicture(id)
  r.feedback.drawnPlayed = played
  r.feedback.drawnLeaving = leaving
}
