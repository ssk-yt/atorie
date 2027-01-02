import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'

import type { AssemblyState } from './materialize'
import { mergeSavedOrder } from './saved-order'

/** Fields that hold a layer's own words or place, never the ID of another layer. */
const OWN_FIELDS: ReadonlySet<string> = new Set(['id', 'name', 'text', 'parentId', 'childIds'])

/** `value` with every layer ID in `ids` replaced, or `value` itself when it holds none. */
function replaceIds(value: unknown, ids: ReadonlyMap<string, string>): unknown {
  if (typeof value === 'string') return ids.get(value) ?? value
  if (typeof value !== 'object' || value === null || ArrayBuffer.isView(value)) return value
  if (Array.isArray(value)) {
    const next = value.map((entry) => replaceIds(entry, ids))
    return next.some((entry, index) => entry !== value[index]) ? next : value
  }
  if (value instanceof Map) {
    const next = [...value].map(([key, entry]) => [replaceIds(key, ids), replaceIds(entry, ids)])
    const same = [...value].every(([key, entry], index) => {
      const [nextKey, nextEntry] = next[index]
      return key === nextKey && entry === nextEntry
    })
    return same ? value : new Map(next as Array<[unknown, unknown]>)
  }
  if (value instanceof Set) {
    const next = [...value].map((entry) => replaceIds(entry, ids))
    return next.every((entry) => value.has(entry)) ? value : new Set(next)
  }
  const entries = Object.entries(value)
  const next = entries.map(([key, entry]) => [ids.get(key) ?? key, replaceIds(entry, ids)] as const)
  const same = next.every(([key, entry], i) => key === entries[i][0] && entry === entries[i][1])
  return same ? value : Object.fromEntries(next)
}

/** Pairs the layers inside a copy of an instance, which are no records, with the present one's. */
function pairInstanceLayers(
  graph: SceneGraph,
  copy: SceneNode,
  present: SceneNode,
  replaced: Map<string, string>
): void {
  const free = graph.getChildren(present.id)
  for (const child of graph.getChildren(copy.id)) {
    if (replaced.has(child.id)) continue
    const source = child.componentId && (replaced.get(child.componentId) ?? child.componentId)
    let index = free.findIndex((other) => source !== null && other.componentId === source)
    if (index === -1)
      index = free.findIndex((other) => other.type === child.type && other.name === child.name)
    if (index === -1) continue
    const [match] = free.splice(index, 1)
    replaced.set(child.id, match.id)
    pairInstanceLayers(graph, child, match, replaced)
  }
}

export interface PresentLayers {
  /** Notes that a record's layer was built beside the one that already had its id. */
  note(node: SceneNode, presentId: string): void
  /** Keeps the layers that were there and takes the ones built beside them away. */
  adopt(): void
}

/**
 * The records whose layers are in the graph already though this reader never built them: a live
 * room hands a tab the layers of every page anyone in it has visited, before the tab reads those
 * pages from its own file. The room's layers are the document as it is now, so they stay, with
 * the edits they have; of the file's, only what the graph lacked joins them. Without this a page
 * read into a room held every layer twice, and sent the second set to everyone.
 */
export function createPresentLayers(
  state: AssemblyState,
  existing: ReadonlySet<string>
): PresentLayers {
  const { graph } = state
  /** The layer that was there, by the one built beside it. */
  const copies = new Map<string, string>()

  /** Moves the layers the graph lacked out of a copy, into the layer it stands beside. */
  function moveMissing(copy: SceneNode, present: SceneNode, replaced: ReadonlyMap<string, string>) {
    const missing = copy.childIds.filter((id) => !replaced.has(id))
    if (missing.length === 0) return
    for (const id of missing) graph.reparentNode(id, present.id)
    // Through the graph, which a reader worker sends the page's changes by.
    graph.updateNode(present.id, {
      childIds: mergeSavedOrder(graph, present.childIds, missing, existing)
    })
  }

  return {
    note(node, presentId) {
      const present = graph.getNode(presentId)
      if (present && present !== node && present.type === node.type) copies.set(node.id, presentId)
    },
    adopt() {
      if (copies.size === 0) return
      const replaced = new Map(copies)
      for (const [id, presentId] of copies) {
        const copy = graph.getNode(id)
        const present = graph.getNode(presentId)
        if (copy?.type === 'INSTANCE' && present) pairInstanceLayers(graph, copy, present, replaced)
      }
      graph.preserveSourceMetadataDuring(() => {
        for (const [id, presentId] of copies) {
          const copy = graph.getNode(id)
          const present = graph.getNode(presentId)
          // What an instance holds follows its component: a layer it lacks was removed there.
          if (copy && present && copy.type !== 'INSTANCE') moveMissing(copy, present, replaced)
        }
      })
      const renamed = (id: string) => replaced.get(id) ?? id
      for (const id of copies.keys()) graph.deleteNode(id)
      graph.preserveSourceMetadataDuring(() => {
        for (const node of graph.nodes.values()) {
          if (existing.has(node.id)) continue
          const changes = Object.fromEntries(
            Object.entries(node).flatMap(([key, value]) => {
              if (OWN_FIELDS.has(key)) return []
              const next = replaceIds(value, replaced)
              return next === value ? [] : [[key, next]]
            })
          )
          if (Object.keys(changes).length > 0) graph.updateNode(node.id, changes)
        }
      })
      for (const map of [state.sources, state.componentIds])
        for (const [sourceId, id] of map) map.set(sourceId, renamed(id))
      for (const id of replaced.keys())
        if (state.savedSizeNodes.delete(id)) state.savedSizeNodes.add(renamed(id))
      for (const [sourceId, component] of state.components) {
        const { root, nodes } = component.materialized
        const present = (node: SceneNode) => graph.getNode(renamed(node.id)) ?? node
        if (![root, ...nodes.values()].some((node) => replaced.has(node.id))) continue
        state.components.set(sourceId, {
          occurrence: component.occurrence,
          materialized: {
            root: present(root),
            nodes: new Map([...nodes].map(([occurrence, node]) => [occurrence, present(node)]))
          }
        })
      }
    }
  }
}
