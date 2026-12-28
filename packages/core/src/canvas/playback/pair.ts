import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import { createDefaultNode } from '@open-pencil/scene-graph/node-defaults'

import type { DocumentChange, StoredLayer } from '#core/editor/history/document-change'

/** A deleted layer as it was: a step stores only the fields that differ from a new layer's. */
export function wholeLayer(stored: StoredLayer): SceneNode {
  return { ...createDefaultNode(() => stored.id, stored.type), ...stored }
}

/** Which of `layers` stands for which of `old`: by type and name first, then the rest by order. */
function counterparts(
  layers: readonly SceneNode[],
  old: readonly StoredLayer[],
  byName = false
): [SceneNode, StoredLayer][] {
  const matches = new Map<SceneNode, StoredLayer>()
  const left = new Set(old)
  const match = (alike: (layer: SceneNode, candidate: StoredLayer) => boolean) => {
    for (const layer of layers) {
      if (matches.has(layer)) continue
      const found = [...left].find((candidate) => alike(layer, candidate))
      if (!found) continue
      matches.set(layer, found)
      left.delete(found)
    }
  }
  match((layer, { type, name }) => type === layer.type && (name ?? '') === layer.name)
  if (!byName) match((layer, { type }) => type === layer.type)
  return [...matches]
}

/** An edit's deleted layers, by whether something new stands in their place. */
export interface ReplacedLayers {
  /** Each new layer with the one it replaces, by the new layer's id. */
  before: Map<string, SceneNode>
  /** The new layer's id by the id of the one it replaces. */
  after: Map<string, string>
}

/**
 * The layers an edit made in place of ones it deleted, as an agent's `render` over a frame does,
 * each with the layer it replaces, so the old one can turn into the new. On the page a frame is
 * matched when it takes the only deleted one's place, or shares its name; layers in a frame by
 * type and name, then by order.
 */
export function pairReplaced(graph: SceneGraph, change: DocumentChange): ReplacedLayers {
  const before = new Map<string, SceneNode>()
  const after = new Map<string, string>()
  if (change.deleted.length === 0 || change.created.length === 0) return { before, after }
  const deleted = new Map(change.deleted.map((layer) => [layer.id, layer]))
  const created = new Set(change.created.map(({ id }) => id))

  function pair(layer: SceneNode, old: StoredLayer) {
    before.set(layer.id, wholeLayer(old))
    after.set(old.id, layer.id)
    const children = graph.getChildren(layer.id).filter(({ id }) => created.has(id))
    const olds = old.childIds.flatMap((id) => deleted.get(id) ?? [])
    for (const [child, match] of counterparts(children, olds)) pair(child, match)
  }

  const oldRoots = change.deleted.filter(({ parentId }) => !parentId || !deleted.has(parentId))
  const newRoots = change.created.flatMap(({ id, parentId }) => {
    const layer = parentId && created.has(parentId) ? undefined : graph.getNode(id)
    return layer ? [layer] : []
  })
  for (const parentId of new Set(newRoots.map((layer) => layer.parentId))) {
    const layers = newRoots.filter((layer) => layer.parentId === parentId)
    const olds = oldRoots.filter((old) => old.parentId === parentId)
    // Frames side by side on a page have nothing to do with each other.
    const onPage = !parentId || graph.getNode(parentId)?.type === 'CANVAS'
    const byName = onPage && (layers.length > 1 || olds.length > 1)
    for (const [layer, old] of counterparts(layers, olds, byName)) pair(layer, old)
  }
  return { before, after }
}
