import type { SceneGraph } from '../graph'
import type { SceneNode } from '../types'

const COPY_MARK = 'I'
const STEP = ';'

const closestInstance = (graph: SceneGraph, id: string): SceneNode | undefined =>
  graph.closest(id, (node) => node.type === 'INSTANCE')

/**
 * The ID a copy's place in an instance spells, as Figma names it: `I<instance>;<layer>`, where a
 * copy in a nested instance adds its layer to that instance's own. A file read again names every
 * copy so, and a copy made live has the same ID from the start.
 */
export function spellCopyId(instanceId: string, layerId: string): string {
  const prefix = instanceId.startsWith(COPY_MARK) ? instanceId : COPY_MARK + instanceId
  return prefix + STEP + layerId
}

/**
 * The layer a source names in the IDs of its copies: itself for a component's own layer, and for
 * a copy in an instance the component nests, the layer that one names. Undefined when its ID does
 * not say, as for a layer whose instance was detached, which a file numbers anew.
 */
function namedLayer(graph: SceneGraph, source: SceneNode): string | undefined {
  if (!source.id.startsWith(COPY_MARK)) {
    return source.parentId && closestInstance(graph, source.parentId) ? undefined : source.id
  }
  return hasSpelledId(graph, source) ? source.id.slice(source.id.lastIndexOf(STEP) + 1) : undefined
}

/** Whether a copy inside an instance has the ID its place spells. */
export function hasSpelledId(graph: SceneGraph, copy: SceneNode): boolean {
  const instance = copy.parentId ? closestInstance(graph, copy.parentId) : undefined
  if (!instance) return false
  return copy.id === spellCopyId(instance.id, copy.id.slice(copy.id.lastIndexOf(STEP) + 1))
}

/** The ID for a new copy of `source` under `parentId`, or undefined for one that needs a fresh ID. */
export function newCopyId(
  graph: SceneGraph,
  source: SceneNode,
  parentId: string
): string | undefined {
  const instance = closestInstance(graph, parentId)
  const layer = instance && namedLayer(graph, source)
  if (!instance || layer === undefined) return undefined
  const id = spellCopyId(instance.id, layer)
  return graph.isEntityIdTaken(id) ? undefined : id
}
