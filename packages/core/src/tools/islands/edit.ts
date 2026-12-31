import type { SceneGraph } from '@open-pencil/scene-graph'
import { computeBounds } from '@open-pencil/scene-graph/geometry'

import {
  boxesOverlap,
  ISLE_GAP,
  ISLE_PADDING,
  isleLinksOf,
  islesOf,
  makeRoom,
  setIsleKey,
  setIsleLinks,
  type IsleLink
} from '#core/editor/isles'

import {
  arrangeIsles,
  boxOf,
  fitIsle,
  LAYER_GAP,
  moveOffOthers,
  packLayers,
  shift,
  topLevelBoxes
} from './place'
import type { IslandOperation } from './schema'

/** The size an isle made with nothing in it has: a desktop screen and the room around it. */
const EMPTY_SIZE = { width: 1536, height: 1120 }

/**
 * Runs an agent's isle operations on a page. The isles touched keep their places while the
 * operations run and are cleared of one another in `finish`, once every layer has its isle.
 */
export function createIslandEditor(graph: SceneGraph, pageId: string, addSection: () => string) {
  /** Isles made here, which may still cover layers meant for the next one. */
  const made = new Set<string>()
  const changed = new Set<string>()

  function islandOf(name: string): string {
    const isles = islesOf(graph, pageId)
    const exact = isles.find(({ id }) => id === name) ?? isles.find(({ key }) => key === name)
    if (exact) return exact.id
    const named = isles.filter((isle) => isle.name === name)
    if (named.length === 1) return named[0].id
    const known = isles.map((isle) => `"${isle.name}" (${isle.id})`).join(', ')
    throw new Error(
      named.length > 1
        ? `${named.length} islands are named "${name}"; use an ID: ${known}`
        : `No island "${name}" on this page. ${known ? `There are ${known}` : 'There are none yet'}`
    )
  }

  /** The layers as given, one inside another of them left to go with it. */
  function layersOf(ids: readonly string[]): string[] {
    const wanted = new Set(ids)
    for (const id of wanted) {
      const node = graph.getNode(id)
      if (!node || node.type === 'CANVAS') throw new Error(`Layer "${id}" not found`)
      if (graph.pageOf(id) !== pageId) throw new Error(`Layer "${id}" is on another page`)
      const owner = graph.closest(node.parentId ?? pageId, (above) => above.type === 'INSTANCE')
      if (owner) {
        throw new Error(
          `Layer "${id}" is inside the instance "${owner.name}"; move ${owner.id} instead`
        )
      }
    }
    return [...wanted].filter(
      (id) => ![...wanted].some((other) => other !== id && graph.isDescendant(id, other))
    )
  }

  function put(isle: string, ids: readonly string[], pack: boolean) {
    if (ids.some((id) => id === isle || graph.isDescendant(isle, id)))
      throw new Error('An island cannot go into itself')
    const before = graph.getChildren(isle).map(({ id }) => boxOf(graph, id))
    const incoming = ids.filter((id) => graph.getNode(id)?.parentId !== isle)
    for (const id of incoming) graph.reparentNode(id, isle)
    if (pack) packLayers(graph, incoming)
    const block = computeBounds(incoming.map((id) => boxOf(graph, id)))
    const area = boxOf(graph, isle)
    const beside =
      before.length > 0 &&
      (!boxesOverlap(block, area) || before.some((box) => boxesOverlap(block, box)))
    if (beside && incoming.length > 0) {
      const held = computeBounds(before)
      const dx = Math.round(held.x + held.width + LAYER_GAP - block.x)
      const dy = Math.round(held.y - block.y)
      for (const id of incoming) shift(graph, id, dx, dy)
    } else if (before.length === 0 && !boxesOverlap(block, area)) {
      const dx = Math.round(area.x + ISLE_PADDING - block.x)
      const dy = Math.round(area.y + ISLE_PADDING - block.y)
      for (const id of incoming) shift(graph, id, dx, dy)
    }
    fitIsle(graph, isle, true)
    changed.add(isle)
  }

  function create({ name, layer_ids, layout, key }: Extract<IslandOperation, { op: 'create' }>) {
    const layers = layer_ids ? layersOf(layer_ids) : []
    const isle = addSection()
    if (layout === 'pack') packLayers(graph, layers)
    const { x, y } = computeBounds(
      layers.length > 0 ? layers.map((id) => boxOf(graph, id)) : topLevelBoxes(graph, pageId)
    )
    // Around its layers from the start, so none of them has to move to be inside.
    graph.updateNode(isle, { name, x, y, ...EMPTY_SIZE })
    if (layers.length > 0) {
      for (const id of layers) graph.reparentNode(id, isle)
      fitIsle(graph, isle, false)
    }
    made.add(isle)
    changed.add(isle)
    if (key) setKey(isle, key)
  }

  function takeOut(ids: readonly string[]) {
    const layers = layersOf(ids).filter((id) => graph.getNode(id)?.parentId !== pageId)
    const all = computeBounds(topLevelBoxes(graph, pageId))
    for (const id of layers) graph.reparentNode(id, pageId)
    const block = computeBounds(layers.map((id) => boxOf(graph, id)))
    const dx = Math.round(all.x - block.x)
    const dy = Math.round(all.y + all.height + ISLE_GAP - block.y)
    for (const id of layers) shift(graph, id, dx, dy)
  }

  /** Changes a key and keeps the lines, which name their ends by it. */
  function setKey(isle: string, key: string) {
    const isles = islesOf(graph, pageId)
    const links = isleLinksOf(graph, pageId)
    const holder = isles.find((other) => other.key === key)
    if (holder) setIsleKey(graph, holder.id, isles.find(({ id }) => id === isle)?.key ?? null)
    setIsleKey(graph, isle, key)
    setIsleLinks(graph, pageId, links)
  }

  function relink(from: string, to: string, link: IsleLink | null) {
    if (from === to) throw new Error('An island cannot be linked to itself')
    const others = isleLinksOf(graph, pageId).filter(
      (other) =>
        !(other.from === from && other.to === to) && !(other.from === to && other.to === from)
    )
    setIsleLinks(graph, pageId, link ? [...others, link] : others)
  }

  function remove(isle: string, deleteLayers: boolean) {
    const links = isleLinksOf(graph, pageId).filter(({ from, to }) => from !== isle && to !== isle)
    if (!deleteLayers) {
      for (const { id } of graph.getChildren(isle)) graph.reparentNode(id, pageId)
    }
    graph.deleteNode(isle)
    setIsleLinks(graph, pageId, links)
    made.delete(isle)
    changed.delete(isle)
  }

  /** Moves what stands too near an isle touched here aside. */
  function finish() {
    // One put inside another since is a section there, and no isle.
    const isles = new Set(islesOf(graph, pageId).map(({ id }) => id))
    for (const id of made) if (isles.has(id)) moveOffOthers(graph, pageId, id)
    for (const id of changed) {
      if (!isles.has(id)) continue
      const boxes = topLevelBoxes(graph, pageId)
      const from = new Map(boxes.map((box) => [box.id, box]))
      for (const { id: moved, x, y } of makeRoom(boxes, id)) {
        const at = from.get(moved)
        if (at) shift(graph, moved, Math.round(x - at.x), Math.round(y - at.y))
      }
    }
    made.clear()
    changed.clear()
  }

  function run(operation: IslandOperation) {
    switch (operation.op) {
      case 'create':
        return create(operation)
      case 'add':
        return put(
          islandOf(operation.island),
          layersOf(operation.layer_ids),
          operation.layout === 'pack'
        )
      case 'take_out':
        return takeOut(operation.layer_ids)
      case 'rename':
        graph.updateNode(islandOf(operation.island), { name: operation.name })
        return
      case 'set_key':
        return setKey(islandOf(operation.island), operation.key)
      case 'fit': {
        const isle = islandOf(operation.island)
        fitIsle(graph, isle, false)
        changed.add(isle)
        return
      }
      case 'resize': {
        const isle = islandOf(operation.island)
        const { width, height } = operation
        graph.updateNode(isle, { width, height })
        // Never smaller than what it holds.
        fitIsle(graph, isle, true)
        changed.add(isle)
        return
      }
      case 'move': {
        const isle = islandOf(operation.island)
        graph.updateNode(isle, { x: operation.x, y: operation.y })
        changed.add(isle)
        return
      }
      case 'link': {
        const [from, to] = [islandOf(operation.from), islandOf(operation.to)]
        return relink(from, to, { from, to, label: operation.label ?? '' })
      }
      case 'unlink':
        return relink(islandOf(operation.from), islandOf(operation.to), null)
      case 'arrange':
        arrangeIsles(graph, pageId, operation.layout)
        made.clear()
        changed.clear()
        return
      case 'remove':
        return remove(islandOf(operation.island), operation.delete_layers ?? false)
    }
  }

  return { finish, run }
}
