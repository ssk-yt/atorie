import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import type { Rect } from '@open-pencil/scene-graph/primitives'

import type { StagedJSXPreview } from '#core/design-jsx/preview/stage'
import type { DocumentChange } from '#core/editor/history/document-change'

import type { LeavingLayer } from './leaving'
import { followsBox } from './plan'

/*
 * Layers an agent is still writing (fork): the document has none of them yet, and the canvas draws
 * them where they are going to be, as it draws deleted ones that fade. Unlike a transient preview,
 * a draft leaves the scene to its tiles, so a large document draws no more than the draft's part.
 */

export interface Draft {
  /** The layers being written, under ids of their own that stay the same from one draft to the next. */
  layers: LeavingLayer[]
  /** Layers of the document that make room for them. */
  moved: Map<string, Partial<SceneNode>>
}

/** A layer closer than this to where the document has it did not move. */
const SAME = 0.01

function draftedRoot(
  staged: SceneGraph,
  root: SceneNode,
  parentId: string,
  id: string
): LeavingLayer['layers'] {
  const layers: LeavingLayer['layers'] = [{ ...root, id, parentId }]
  for (const layer of layers) {
    const children = layer.childIds.flatMap((childId, index) => {
      const child = staged.getNode(childId)
      return child ? [{ ...child, id: `${layer.id}/${index}`, parentId: layer.id }] : []
    })
    layer.childIds = children.map((child) => child.id)
    for (const child of children) layers.push(child)
  }
  return layers
}

/** The staged JSX as a draft over `graph`, its layers named by `key` and their place in the JSX. */
export function draftOf(
  graph: SceneGraph,
  { graph: staged, renderedIds }: Pick<StagedJSXPreview, 'graph' | 'renderedIds'>,
  key: string
): Draft {
  const ids = new Map(renderedIds.map((id, index) => [id, `${key}/${index}`]))
  const layers = [...ids].flatMap(([stagedId, id]) => {
    const root = staged.getNode(stagedId)
    const parent = root?.parentId ? staged.getNode(root.parentId) : undefined
    if (!root || !parent || !graph.getNode(parent.id)) return []
    // On a page the staged graph has only the roots, which go over what is there.
    const siblings =
      parent.type === 'CANVAS'
        ? [...(graph.getNode(parent.id)?.childIds ?? []), ...renderedIds]
        : parent.childIds
    const over = siblings
      .slice(0, siblings.indexOf(stagedId))
      .map((other) => ids.get(other) ?? other)
    return [
      {
        layers: draftedRoot(staged, root, parent.id, id),
        parentId: parent.id,
        over: over.reverse()
      }
    ]
  })
  const moved = new Map<string, Partial<SceneNode>>()
  for (const node of staged.nodes.values()) {
    const now = graph.getNode(node.id)
    if (!now || now.type === 'CANVAS') continue
    const values: Partial<SceneNode> = {}
    for (const field of ['x', 'y', 'width', 'height'] as const) {
      const sizes = field === 'width' || field === 'height'
      if (sizes && !followsBox(now)) continue
      if (Math.abs(node[field] - now[field]) > SAME) values[field] = node[field]
    }
    if (Object.keys(values).length > 0) moved.set(node.id, values)
  }
  return { layers, moved }
}

const layersOf = (draft: Draft | undefined) =>
  new Map(draft?.layers.flatMap(({ layers }) => layers.map((layer) => [layer.id, layer] as const)))

/**
 * What `next` adds to `previous`, as an edit of the document that has the draft in it. Read it
 * while `graph` holds what the document does.
 */
export function draftChange(
  graph: SceneGraph,
  pageId: string,
  next: Draft,
  previous?: Draft
): DocumentChange {
  const before = layersOf(previous)
  const updated: DocumentChange['updated'] = []
  const update = (id: string, was: Partial<SceneNode>) =>
    updated.push({
      id,
      fields: { id, before: was, after: {}, absent: { before: [], after: [] } },
      source: null,
      fig: null
    })
  const created = [...layersOf(next).values()].filter((layer) => {
    const was = before.get(layer.id)
    if (was?.type !== layer.type) return true
    update(layer.id, was)
    return false
  })
  for (const id of new Set([...next.moved.keys(), ...(previous?.moved.keys() ?? [])])) {
    const node = graph.getNode(id)
    if (!node) continue
    const { x, y, width, height } = node
    update(id, { x, y, width, height, ...previous?.moved.get(id) })
  }
  return {
    pageId,
    pageIds: [pageId],
    created,
    deleted: [],
    updated,
    children: { before: [], after: [] },
    variables: [],
    collections: []
  }
}

/** Where on the page the draft is, to tell what drawing it costs. `graph` must hold the draft. */
export function draftAreas(graph: SceneGraph, { layers, moved }: Draft): Rect[] {
  return [...layers.map(({ layers: [root] }) => root.id), ...moved.keys()].flatMap((id) =>
    graph.getNode(id) ? [graph.getAbsoluteBounds(id)] : []
  )
}

/** The layers of an edit that a draft had already, in the draft and in the document. */
export interface DraftedLayers {
  /** What the draft had, by the document's layer. */
  before: Map<string, SceneNode>
  /** The document's layer, by the draft's. */
  now: Map<string, string>
}

/**
 * The layers of `change` that the draft had already, so the hand goes on with them rather than
 * making them anew: matched by their place, as both come from one JSX.
 */
export function pairDrafted(
  graph: SceneGraph,
  change: DocumentChange,
  draft: Draft
): DraftedLayers {
  const pairs: DraftedLayers = { before: new Map(), now: new Map() }
  const drafted = layersOf(draft)
  const created = new Set(change.created.map(({ id }) => id))
  const pair = (id: string, was: SceneNode | undefined) => {
    const node = graph.getNode(id)
    if (!node || was?.type !== node.type) return
    pairs.before.set(id, was)
    pairs.now.set(was.id, id)
    for (const [index, childId] of node.childIds.entries()) {
      if (created.has(childId)) pair(childId, drafted.get(was.childIds[index] ?? ''))
    }
  }
  const roots = [...draft.layers]
  for (const { id, parentId } of change.created) {
    if (parentId && created.has(parentId)) continue
    const at = roots.findIndex((root) => root.parentId === parentId)
    if (at !== -1) pair(id, roots.splice(at, 1)[0]?.layers[0])
  }
  return pairs
}
