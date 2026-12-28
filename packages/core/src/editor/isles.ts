import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import { getAxisAlignedWorldBounds } from '@open-pencil/scene-graph/coordinate'
import type { Rect } from '@open-pencil/scene-graph/primitives'

import type { EditorViewState } from '#core/editor/types'

/**
 * Isles (beta): a page's top-level sections shown one at a time. They only change what a pane
 * shows and what its gestures reach; the document, its undo history, and agents know nothing of
 * them.
 */
type IsleView = Pick<EditorViewState, 'currentPageId' | 'isles' | 'isleId'>

const ISLE_KEY = 'isle.key'
const ISLE_LINKS = 'isle.links'
/** The digits isles without a key of their own are given, in order. */
const ISLE_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']
/** Room kept between an isle's edge and what it holds. */
export const ISLE_PADDING = 48

export interface Isle {
  id: string
  name: string
  /** The digit that jumps to it, or null past the tenth. */
  key: string | null
  bounds: Rect
}

/** The isle a pane is in; null on the map, and wherever isles are off. */
export function openIsle(state: IsleView): string | null {
  return state.isles ? state.isleId : null
}

/** What a pane shows and edits: the isle it is in, or its page. */
export function shownRoot(state: IsleView): string {
  return openIsle(state) ?? state.currentPageId
}

/** Whether a pane shows every isle of its page, each moved and opened as a whole. */
export function onIsleMap(state: IsleView): boolean {
  return state.isles && !state.isleId
}

function isleNodes(graph: SceneGraph, pageId: string): SceneNode[] {
  return graph.getChildren(pageId).filter((node) => node.type === 'SECTION' && node.visible)
}

function stored(node: SceneNode, key: string): string {
  return node.pluginData.find((entry) => entry.key === key)?.value ?? ''
}

/** A page's isles, by their key: the one given to them, or the next free digit. */
export function islesOf(graph: SceneGraph, pageId: string): Isle[] {
  const nodes = isleNodes(graph, pageId)
  const taken = new Set(nodes.map((node) => stored(node, ISLE_KEY)))
  const free = ISLE_KEYS.filter((digit) => !taken.has(digit))
  return nodes
    .map((node) => ({
      id: node.id,
      name: node.name,
      key: stored(node, ISLE_KEY) || (free.shift() ?? null),
      bounds: getAxisAlignedWorldBounds(node, graph)
    }))
    .sort((a, b) => order(a.key) - order(b.key))
}

function order(key: string | null): number {
  if (key === null) return 11
  return key === '0' ? 10 : Number(key)
}

export interface IsleLink {
  from: string
  to: string
  label: string
}

/** The lines drawn between a page's isles; one whose end is gone is left out. */
export function isleLinksOf(graph: SceneGraph, pageId: string): IsleLink[] {
  const nodes = isleNodes(graph, pageId)
  const byKey = new Map(islesOf(graph, pageId).map((isle) => [isle.key, isle.id]))
  return nodes.flatMap((node) =>
    stored(node, ISLE_LINKS)
      .split('\n')
      .flatMap((line) => {
        const [key, label = ''] = line.split('\t')
        const to = byKey.get(key)
        return to ? [{ from: node.id, to, label }] : []
      })
  )
}

/** The isle a layer is in, itself included; null for a layer outside every isle. */
export function isleOf(graph: SceneGraph, pageId: string, nodeId: string): string | null {
  let node = graph.getNode(nodeId)
  while (node?.parentId && node.parentId !== pageId) node = graph.getNode(node.parentId)
  return node?.parentId === pageId && node.type === 'SECTION' ? node.id : null
}

/** What a click on the map takes: the whole isle, or a loose top-level layer. */
export function hitOnIsleMap(
  graph: SceneGraph,
  pageId: string,
  cx: number,
  cy: number,
  pad: number
): SceneNode | null {
  let node = graph.hitTestDeep(cx, cy, pageId, pad) ?? graph.hitTestOpenContainer(cx, cy, pageId)
  while (node?.parentId && node.parentId !== pageId) node = graph.getNode(node.parentId) ?? null
  return node
}
