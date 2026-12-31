import type { SceneGraph } from '@open-pencil/scene-graph'
import { getAxisAlignedWorldBounds } from '@open-pencil/scene-graph/coordinate'
import { computeBounds } from '@open-pencil/scene-graph/geometry'
import type { Rect } from '@open-pencil/scene-graph/primitives'

import {
  boxesOverlap,
  ISLE_GAP,
  ISLE_PADDING,
  isleLinksOf,
  islesOf,
  type PlacedBox
} from '#core/editor/isles'

/** Room between layers laid out inside an isle. */
export const LAYER_GAP = 80
/** Room between rows of isles, for their names and the lines joining them. */
const ROW_GAP = 240
/** How much wider than tall a packed isle or a grid of them comes out. */
const PACKED_ASPECT = 1.6

export function boxOf(graph: SceneGraph, id: string): PlacedBox {
  const node = graph.getNode(id)
  return { id, ...(node ? getAxisAlignedWorldBounds(node, graph) : computeBounds([])) }
}

/** What stands on a page, connectors aside, which follow what they join. */
export function topLevelBoxes(graph: SceneGraph, pageId: string): PlacedBox[] {
  return graph
    .getChildren(pageId)
    .filter((node) => node.visible && node.type !== 'CONNECTOR')
    .map((node) => boxOf(graph, node.id))
}

/** Moves a layer whose parent neither turns nor scales it, as a page's and an isle's do not. */
export function shift(graph: SceneGraph, id: string, dx: number, dy: number) {
  const node = graph.getNode(id)
  if (node && (dx !== 0 || dy !== 0)) graph.updateNode(id, { x: node.x + dx, y: node.y + dy })
}

function moveTo(graph: SceneGraph, box: PlacedBox, x: number, y: number) {
  shift(graph, box.id, Math.round(x - box.x), Math.round(y - box.y))
}

/** Lays layers out in rows from where their block starts, in the order given. */
export function packLayers(graph: SceneGraph, ids: readonly string[]) {
  const boxes = ids.map((id) => boxOf(graph, id))
  const start = computeBounds(boxes)
  layInRows(graph, boxes, start, LAYER_GAP)
}

function layInRows(graph: SceneGraph, boxes: readonly PlacedBox[], start: Rect, gap: number) {
  const area = boxes.reduce((sum, box) => sum + (box.width + gap) * (box.height + gap), 0)
  const widest = boxes.reduce((most, box) => Math.max(most, box.width), 0)
  const limit = Math.max(widest, Math.sqrt(area * PACKED_ASPECT))
  let [x, y, tallest] = [0, 0, 0]
  for (const box of boxes) {
    if (x > 0 && x + box.width > limit) {
      y += tallest + gap
      ;[x, tallest] = [0, 0]
    }
    moveTo(graph, box, start.x + x, start.y + y)
    x += box.width + gap
    tallest = Math.max(tallest, box.height)
  }
}

/** Sets an isle around its layers, which stay where they are; `grow` only ever makes it larger. */
export function fitIsle(graph: SceneGraph, id: string, grow: boolean) {
  const layers = graph.getChildren(id)
  const shown = layers.filter((node) => node.visible).map((node) => boxOf(graph, node.id))
  const isle = graph.getNode(id)
  if (!isle || shown.length === 0) return
  const held = computeBounds(shown)
  const around = {
    x: Math.floor(held.x - ISLE_PADDING),
    y: Math.floor(held.y - ISLE_PADDING),
    width: Math.ceil(held.width + ISLE_PADDING * 2),
    height: Math.ceil(held.height + ISLE_PADDING * 2)
  }
  const next = grow ? computeBounds([around, boxOf(graph, id)]) : around
  const [dx, dy] = [isle.x - next.x, isle.y - next.y]
  graph.updateNode(id, { x: next.x, y: next.y, width: next.width, height: next.height })
  for (const { id: layer } of layers) shift(graph, layer, dx, dy)
}

/** Puts an isle to the right of everything else when it covers something not its own. */
export function moveOffOthers(graph: SceneGraph, pageId: string, id: string) {
  const box = boxOf(graph, id)
  const others = topLevelBoxes(graph, pageId).filter((other) => other.id !== id)
  if (!others.some((other) => boxesOverlap(box, other))) return
  const all = computeBounds(others)
  moveTo(graph, box, all.x + all.width + ISLE_GAP, all.y)
}

/** The page's isles by how far down the links they are; one no link reaches comes last. */
function levelsOf(graph: SceneGraph, pageId: string): string[][] {
  const ids = islesOf(graph, pageId).map(({ id }) => id)
  const links = isleLinksOf(graph, pageId)
  const linked = new Set(links.flatMap(({ from, to }) => [from, to]))
  const under = new Set(links.map(({ to }) => to))
  const placed = new Set<string>()
  const levels: string[][] = []
  const chain = ids.filter((id) => linked.has(id))
  let level = chain.filter((id) => !under.has(id))
  // Isles linked in a ring have no top one; the first by key leads.
  if (level.length === 0) level = chain.slice(0, 1)
  while (level.length > 0) {
    for (const id of level) placed.add(id)
    levels.push(level)
    const above = new Set(level)
    const below = new Set(links.filter(({ from }) => above.has(from)).map(({ to }) => to))
    level = chain.filter((id) => below.has(id) && !placed.has(id))
    if (level.length === 0) level = chain.filter((id) => !placed.has(id)).slice(0, 1)
  }
  const rest = ids.filter((id) => !linked.has(id))
  return rest.length > 0 ? [...levels, rest] : levels
}

/** Lays out every isle of a page, and puts loose layers they would cover below them. */
export function arrangeIsles(graph: SceneGraph, pageId: string, layout: 'tree' | 'row' | 'grid') {
  const isles = islesOf(graph, pageId)
  const boxes = isles.map(({ id }) => boxOf(graph, id))
  if (boxes.length === 0) return
  const start = computeBounds(boxes)
  if (layout === 'grid') layInRows(graph, boxes, start, ISLE_GAP)
  else {
    const rows = (layout === 'tree' ? levelsOf(graph, pageId) : [isles.map(({ id }) => id)]).map(
      (ids) => ids.map((id) => boxOf(graph, id))
    )
    const widthOf = (row: PlacedBox[]) =>
      row.reduce((sum, box) => sum + box.width + ISLE_GAP, -ISLE_GAP)
    const widest = rows.reduce((most, row) => Math.max(most, widthOf(row)), 0)
    let y = start.y
    for (const row of rows) {
      let x = start.x + (widest - widthOf(row)) / 2
      for (const box of row) {
        moveTo(graph, box, x, y)
        x += box.width + ISLE_GAP
      }
      y += row.reduce((most, box) => Math.max(most, box.height), 0) + ROW_GAP
    }
  }
  const held = new Set(isles.map(({ id }) => id))
  const placed = isles.map(({ id }) => boxOf(graph, id))
  const loose = topLevelBoxes(graph, pageId).filter(({ id }) => !held.has(id))
  if (!loose.some((box) => placed.some((isle) => boxesOverlap(box, isle)))) return
  const all = computeBounds(placed)
  const down = Math.round(all.y + all.height + ROW_GAP - computeBounds(loose).y)
  for (const { id } of loose) shift(graph, id, 0, down)
}
