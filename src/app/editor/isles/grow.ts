import { ISLE_PADDING, islesOf, makeRoom } from '@open-pencil/core'
import { computeBounds } from '@open-pencil/scene-graph/geometry'

import type { EditorStore } from '@/app/editor/session'

type Place = { id: string; x: number; y: number; width?: number; height?: number }

/**
 * Grows the open isle over what was drawn or dragged past its edge, and moves the isles it would
 * then cover out of the way, as part of the step that made it too small.
 */
export function growIsle(store: EditorStore, isleId: string) {
  const { graph } = store
  const isle = graph.getNode(isleId)
  const children = graph.getChildren(isleId)
  const shown = children.filter((node) => node.visible)
  if (!isle || shown.length === 0) return
  const over = (value: number) => Math.max(0, Math.round(value))
  const held = computeBounds(shown)
  const left = over(ISLE_PADDING - held.x)
  const top = over(ISLE_PADDING - held.y)
  const right = over(held.x + held.width + ISLE_PADDING - isle.width)
  const bottom = over(held.y + held.height + ISLE_PADDING - isle.height)
  if (!left && !top && !right && !bottom) return

  const grown = {
    x: isle.x - left,
    y: isle.y - top,
    width: isle.width + left + right,
    height: isle.height + top + bottom
  }
  const after: Place[] = [
    { id: isleId, ...grown },
    ...children.map((n) => ({ id: n.id, x: n.x + left, y: n.y + top }))
  ]
  const boxes = islesOf(graph, store.state.currentPageId).map(({ id, bounds }) =>
    id === isleId ? { id, ...grown } : { id, ...bounds }
  )
  for (const { id, x, y } of makeRoom(boxes, isleId)) after.push({ id, x, y })
  const before = after.flatMap(({ id }): Place[] => {
    const node = graph.getNode(id)
    if (!node) return []
    const size = id === isleId ? { width: node.width, height: node.height } : {}
    return [{ id, x: node.x, y: node.y, ...size }]
  })
  const place = (places: Place[]) => {
    for (const { id, ...at } of places) if (graph.getNode(id)) graph.updateNode(id, at)
    store.requestRender()
  }
  place(after)
  store.undo.extendLastStep({
    label: 'エリアを広げる',
    forward: () => place(after),
    inverse: () => place(before)
  })
}
