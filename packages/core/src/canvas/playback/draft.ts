import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import type { Rect } from '@open-pencil/scene-graph/primitives'

import type { StagedJSXPreview } from '#core/design-jsx/preview/stage'
import type { DocumentChange } from '#core/editor/history/document-change'

import type { LeavingLayer } from './leaving'
import { followsBox, type EditPlayback } from './plan'
import type { PlayedValues } from './values'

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

/** A draft's part of a step plays this long at most: the next one is soon there. */
const DRAFT_STEP_MS = 240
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

/** Plays a draft's step at once and briefly, so the canvas keeps up with what is written. */
export function hurryDraft(playback: EditPlayback): EditPlayback {
  const added = playback.tracks.filter(({ isNew }) => isNew).length
  let index = 0
  const tracks = playback.tracks.map((track) => {
    const start = track.isNew ? (index++ * DRAFT_STEP_MS) / added : 0
    return { ...track, start, end: start + Math.min(DRAFT_STEP_MS, track.end - track.start) }
  })
  return { ...playback, tracks, total: tracks.reduce((last, { end }) => Math.max(last, end), 0) }
}

/** Where on the page the draft is, to tell what drawing it costs. `graph` must hold the draft. */
export function draftAreas(graph: SceneGraph, { layers, moved }: Draft): Rect[] {
  return [...layers.map(({ layers: [root] }) => root.id), ...moved.keys()].flatMap((id) =>
    graph.getNode(id) ? [graph.getAbsoluteBounds(id)] : []
  )
}

/** The layer written last: the end of the last-child chain. */
export function newestDrafted({ layers }: Draft): SceneNode | undefined {
  const last = layers.at(-1)?.layers
  const byId = new Map(last?.map((layer) => [layer.id, layer]))
  let node = last?.[0]
  for (let next = node; next; next = byId.get(next.childIds.at(-1) ?? '')) node = next
  return node
}

/**
 * The layers of `change` that the draft showed already, each with how it was shown, so they go on
 * from there rather than being drawn anew: matched by their place, as both come from one JSX.
 */
export function pairDrafted(
  graph: SceneGraph,
  change: DocumentChange,
  draft: Draft,
  shown: PlayedValues
): Map<string, SceneNode> {
  const pairs = new Map<string, SceneNode>()
  const drafted = layersOf(draft)
  const created = new Set(change.created.map(({ id }) => id))
  const pair = (id: string, was: SceneNode | undefined) => {
    const node = graph.getNode(id)
    if (!node || was?.type !== node.type) return
    pairs.set(id, { ...was, ...shown.get(was.id) })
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
