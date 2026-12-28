import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'

import type { DocumentChange } from '#core/editor/history/document-change'

import { wholeLayer, type ReplacedLayers } from './pair'

/** A layer an edit deleted, drawn a moment longer while it fades: the document has it no more. */
export interface LeavingLayer {
  /** The deleted layer, then the layers in it. */
  layers: [SceneNode, ...SceneNode[]]
  parentId: string
  /** The layers it lay over in its parent, nearest first. */
  over: string[]
}

/** An edit that deletes more than this shows it at once. */
const MAX_LEAVING = 60
const MAX_LEAVING_LAYERS = 400

/**
 * The layers `change` deleted with nothing in their place, by the frame they were in, or the one
 * that stands in its place now.
 */
export function leavingLayers(
  graph: SceneGraph,
  change: DocumentChange,
  replaced: ReplacedLayers
): LeavingLayer[] {
  const deleted = new Map(change.deleted.map((layer) => [layer.id, layer]))
  const order = new Map(change.children.before.map(({ id, childIds }) => [id, childIds]))
  const now = (id: string) => replaced.after.get(id) ?? id
  const found: LeavingLayer[] = []
  let count = 0
  for (const old of change.deleted) {
    if (replaced.after.has(old.id) || !old.parentId) continue
    if (deleted.has(old.parentId) && !replaced.after.has(old.parentId)) continue
    const parent = graph.getNode(now(old.parentId))
    if (!parent) continue
    const root = { ...wholeLayer(old), parentId: parent.id }
    const layers: LeavingLayer['layers'] = [root]
    for (const layer of layers) {
      const children = layer.childIds.flatMap((id) => {
        const child = replaced.after.has(id) ? undefined : deleted.get(id)
        return child ? [wholeLayer(child)] : []
      })
      layer.childIds = children.map(({ id }) => id)
      for (const child of children) layers.push(child)
    }
    count += layers.length
    if (found.length === MAX_LEAVING || count > MAX_LEAVING_LAYERS) return []
    const siblings = deleted.get(old.parentId)?.childIds ?? order.get(old.parentId) ?? []
    const over = siblings.slice(0, Math.max(0, siblings.indexOf(old.id))).map(now)
    found.push({ layers, parentId: parent.id, over: over.reverse() })
  }
  return found
}

/**
 * Runs `run` with the leaving layers back in the document, and takes them out right after; `run`
 * must not await. One whose place is gone, or that an undo brought back, is left out.
 */
export function withLeavingLayers<T>(
  graph: SceneGraph,
  leaving: readonly LeavingLayer[],
  run: () => T
): T {
  const added: string[] = []
  const lists: [SceneNode, string[]][] = []
  for (const { layers, parentId, over } of leaving) {
    const parent = graph.getNode(parentId)
    if (!parent || layers.some(({ id }) => graph.nodes.has(id))) continue
    for (const layer of layers) {
      graph.nodes.set(layer.id, layer)
      added.push(layer.id)
    }
    lists.push([parent, parent.childIds])
    const under = over.find((id) => parent.childIds.includes(id))
    parent.childIds = parent.childIds.toSpliced(
      under === undefined ? 0 : parent.childIds.indexOf(under) + 1,
      0,
      layers[0].id
    )
  }
  try {
    return run()
  } finally {
    for (const [parent, childIds] of lists.reverse()) parent.childIds = childIds
    for (const id of added) graph.nodes.delete(id)
    if (added.length > 0) graph.clearAbsPosCache()
  }
}
