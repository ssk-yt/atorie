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
export { boxesOverlap, ISLE_GAP, makeRoom, type PlacedBox } from './room'

/** Room kept between an isle's edge and what it holds. */
export const ISLE_PADDING = 48

export interface Isle {
  id: string
  name: string
  /** The number that jumps to it, from 1. */
  key: string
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

/** The key an isle was given. The tenth's was once the digit typed for it, 0. */
function givenKey(node: SceneNode): string {
  return tenth(stored(node, ISLE_KEY))
}

function tenth(key: string): string {
  return key === '0' ? '10' : key
}

function store(graph: SceneGraph, node: SceneNode, key: string, value: string) {
  const rest = node.pluginData.filter((entry) => entry.key !== key)
  graph.updateNode(node.id, {
    pluginData: value ? [...rest, { pluginId: '', key, value }] : rest
  })
}

/**
 * A page's isles, by their key: the one given to them, or the next free number. A copy of an isle
 * has its key too, so of two with one key the later is given another.
 */
export function islesOf(graph: SceneGraph, pageId: string): Isle[] {
  const nodes = isleNodes(graph, pageId)
  const holders = new Map<string, string>()
  for (const node of nodes) {
    const key = givenKey(node)
    if (key && !holders.has(key)) holders.set(key, node.id)
  }
  let last = 0
  const nextFree = () => {
    do last++
    while (holders.has(String(last)))
    return String(last)
  }
  return nodes
    .map((node) => {
      const key = givenKey(node)
      return {
        id: node.id,
        name: node.name,
        key: key && holders.get(key) === node.id ? key : nextFree(),
        bounds: getAxisAlignedWorldBounds(node, graph)
      }
    })
    .sort((a, b) => Number(a.key) - Number(b.key))
}

/**
 * The isle the digits typed one after another name: 1 then 2 is the twelfth when there is one, and
 * otherwise the second. 0 by itself is the tenth.
 */
export function isleTyped(isles: readonly Isle[], typed: string): Isle | undefined {
  const named = (key: string) => isles.find((isle) => isle.key === tenth(key))
  return named(typed) ?? named(typed.slice(-1))
}

/** Gives an isle a key of its own, or with null leaves it the next free number. */
export function setIsleKey(graph: SceneGraph, id: string, key: string | null) {
  const node = graph.getNode(id)
  if (node) store(graph, node, ISLE_KEY, key ?? '')
}

export interface IsleLink {
  from: string
  to: string
  label: string
}

/** The lines drawn between a page's isles; one whose end is gone is left out. */
export function isleLinksOf(graph: SceneGraph, pageId: string): IsleLink[] {
  const nodes = isleNodes(graph, pageId)
  const ends = new Map(
    islesOf(graph, pageId).flatMap(({ id, key }) => [[id, id] as const, [key, id] as const])
  )
  return nodes.flatMap((node) =>
    stored(node, ISLE_LINKS)
      .split('\n')
      .flatMap((line) => {
        const [key, label = ''] = line.split('\t')
        const to = ends.get(tenth(key))
        return to ? [{ from: node.id, to, label }] : []
      })
  )
}

/**
 * Writes the lines drawn between a page's isles in place of those there. A line names its end by
 * key, so it holds when the page is copied; so each end keeps the key it has.
 */
export function setIsleLinks(graph: SceneGraph, pageId: string, links: readonly IsleLink[]) {
  const isles = islesOf(graph, pageId)
  const keys = new Map(isles.map(({ id, key }) => [id, key]))
  for (const { from, to } of links) {
    for (const id of [from, to]) setIsleKey(graph, id, keys.get(id) ?? null)
  }
  for (const { id } of isles) {
    const node = graph.getNode(id)
    const lines = links
      .filter((link) => link.from === id)
      .map(({ to, label }) => `${keys.get(to) ?? to}\t${label}`)
      .join('\n')
    if (node && lines !== stored(node, ISLE_LINKS)) store(graph, node, ISLE_LINKS, lines)
  }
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
