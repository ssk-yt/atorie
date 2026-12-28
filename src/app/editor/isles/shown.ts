import { isleOf, islesOf, onIsleMap, openIsle } from '@open-pencil/core'
import type { Rect, Vector } from '@open-pencil/scene-graph/primitives'

import type { EditorStore } from '@/app/editor/session'

/** Whether a layer is in what the pane shows: always, unless the pane is in another isle. */
export function inShownIsle(store: EditorStore, nodeId: string): boolean {
  const open = openIsle(store.state)
  return !open || isleOf(store.graph, store.state.currentPageId, nodeId) === open
}

/** Whether a code layer may run: the map shows its still, and an unseen isle runs nothing. */
export function playsHere(store: EditorStore, nodeId: string): boolean {
  return !onIsleMap(store.state) && inShownIsle(store, nodeId)
}

export function holds(bounds: Rect, at: Vector): boolean {
  return (
    at.x >= bounds.x &&
    at.y >= bounds.y &&
    at.x <= bounds.x + bounds.width &&
    at.y <= bounds.y + bounds.height
  )
}

export function pointInShownIsle(store: EditorStore, at: Vector): boolean {
  const open = openIsle(store.state)
  return !open || holds(store.graph.getAbsoluteBounds(open), at)
}

/** Brings a point of the page on screen: from inside another isle, the one it is in opens. */
export function openIsleAt(store: EditorStore, at: Vector) {
  if (pointInShownIsle(store, at)) return
  const isles = islesOf(store.graph, store.state.currentPageId)
  store.state.isleId = isles.find(({ bounds }) => holds(bounds, at))?.id ?? null
}
