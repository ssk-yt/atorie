import { isEqual, omit, pick } from 'es-toolkit'

import type { Fill, SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import type { Rect } from '@open-pencil/scene-graph/primitives'
import { appendAll } from '@open-pencil/std/arrays'

import type { DocumentChange } from '#core/editor/history/document-change'

import { gesturesFor, PLAYED_FIELDS, type Act, type Follower } from './gestures'
import { leavingLayers, type LeavingLayer } from './leaving'
import { pairReplaced } from './pair'

/*
 * An agent's edit, played on the canvas (fork): the agent's hand makes it, one layer after another
 * and one gesture at a time (`gestures.ts`), while what the layout moves goes along. It only shows
 * the edit; the document holds it already.
 */

export interface EditPlayback {
  /** What the hand does, in order. */
  acts: Act[]
  /** Layers that go to their new place by themselves, at once. */
  settling: Follower[]
  /** Where on the page it plays, before and after: what each of its frames draws again. */
  areas: Rect[]
}

/** New layers drawn one by one; past this, the rest of a frame's layers appear with it. */
const MAX_NEW_UNITS = 60
/** An edit that moves more layers than this shows at once. */
const MAX_CHANGED = 150
/** Changed layers the hand goes to one by one; the rest change along with the last of them. */
const MAX_LED = 12

/** A layer smaller than this on screen, or a text with smaller type, shows its change at once. */
const SMALLEST_SEEN_PX = 16
const SMALLEST_TYPE_PX = 5

const SIZE_FIELDS = ['width', 'height'] as const
const PLACE_FIELDS = new Set<string>(['x', 'y', 'rotation', ...SIZE_FIELDS])

/** A box this large on screen is drawn in its own colour, or its first grey would flash. */
const MAX_BLANK_PX = 240
/** A paint this light is drawn as it is: there is little to see in it being painted. */
const LIGHT = 0.88
const BLANK: Fill = {
  type: 'SOLID',
  color: { r: 0.85, g: 0.85, b: 0.85, a: 1 },
  opacity: 1,
  visible: true
}

const CONTAINERS = new Set<SceneNode['type']>([
  'FRAME',
  'GROUP',
  'SECTION',
  'COMPONENT',
  'COMPONENT_SET'
])

/** Whether the layer's drawing follows its box alone, not an outline kept at one size. */
export function followsBox(node: SceneNode): boolean {
  if (node.type === 'TEXT') return !node.textPathData
  return (
    !node.vectorNetwork &&
    node.fillGeometry.length === 0 &&
    (CONTAINERS.has(node.type) || node.type === 'RECTANGLE' || node.type === 'ELLIPSE')
  )
}

function inBooleanOperation(graph: SceneGraph, node: SceneNode): boolean {
  return Boolean(
    node.parentId && graph.closest(node.parentId, ({ type }) => type === 'BOOLEAN_OPERATION')
  )
}

function meets(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.y < b.y + b.height && a.x + a.width > b.x && a.y + a.height > b.y
}

export interface PlaybackScope {
  pageId: string
  /** What is on screen, in page coordinates: a layer elsewhere shows its change at once. */
  view: Rect
  /** Screen pixels per page unit: what is too small to follow on screen shows at once. */
  scale?: number
  /** Layers to leave alone, such as the text being edited. */
  skip?: (nodeId: string) => boolean
  /** New layers the canvas had already as they were written, each as it was then. */
  drafted?: ReadonlyMap<string, SceneNode>
  /** The edit is a step of something still being made, whose layers find their place themselves. */
  settles?: boolean
}

/** Whether layers under `parent` are drawn as layers, on the page shown. */
function watchablePlace(graph: SceneGraph, parent: SceneNode, scope: PlaybackScope): boolean {
  return (
    parent.type !== 'BOOLEAN_OPERATION' &&
    graph.pageOf(parent.id) === scope.pageId &&
    !inBooleanOperation(graph, parent)
  )
}

/** Where a layer is on the page and, for one that was there before the edit, where it was. */
function placesOf(graph: SceneGraph, node: SceneNode, before?: SceneNode): Rect[] {
  const now = graph.getAbsoluteBounds(node.id)
  if (!before) return [now]
  const { width, height } = before
  return [now, { x: now.x + before.x - node.x, y: now.y + before.y - node.y, width, height }]
}

/** Whether a box is on screen, and large enough there for the eye to follow. */
function seen(place: Rect, { view, scale = 1 }: PlaybackScope): boolean {
  return meets(place, view) && Math.max(place.width, place.height) * scale >= SMALLEST_SEEN_PX
}

/** Whether a layer of the edit can be watched: shown, on this page, and on screen. */
function watchable(graph: SceneGraph, node: SceneNode, scope: PlaybackScope, before?: SceneNode) {
  if (!node.visible || node.type === 'CANVAS' || scope.skip?.(node.id)) return false
  if (graph.pageOf(node.id) !== scope.pageId || inBooleanOperation(graph, node)) return false
  return placesOf(graph, node, before).some((place) => seen(place, scope))
}

/** What the edit changed on a layer that was there before it, or stands in a deleted one's place. */
function changedFields(node: SceneNode, before: SceneNode, legible: boolean): Partial<SceneNode> {
  const typed = node.type === 'TEXT' && node.text !== before.text
  const fields: (keyof SceneNode)[] = PLAYED_FIELDS.filter(
    (field) =>
      !isEqual(node[field], before[field]) &&
      // A text's box follows what is typed.
      ((followsBox(node) && !typed) || !SIZE_FIELDS.some((size) => size === field))
  )
  if (typed && legible) fields.push('text')
  return pick(before, fields)
}

/** Whether the layout, rather than the edit, gave the layer the place and size that changed. */
function laidOut(graph: SceneGraph, node: SceneNode, from: Partial<SceneNode>): boolean {
  if (!Object.keys(from).every((field) => PLACE_FIELDS.has(field))) return false
  if (from.rotation !== undefined) return false
  const parent = node.parentId ? graph.getNode(node.parentId) : undefined
  const inRow = parent && parent.layoutMode !== 'NONE' && node.layoutPositioning !== 'ABSOLUTE'
  if ((from.x !== undefined || from.y !== undefined) && !inRow) return false
  return SIZE_FIELDS.every((size) => {
    if (from[size] === undefined || node.type === 'TEXT') return true
    const horizontal = size === 'width'
    if (node.layoutMode !== 'NONE') {
      const main = (node.layoutMode === 'HORIZONTAL') === horizontal
      if ((main ? node.primaryAxisSizing : node.counterAxisSizing) === 'HUG') return true
    }
    if (!inRow) return false
    const main = (parent.layoutMode === 'HORIZONTAL') === horizontal
    return main ? node.layoutGrow > 0 : node.layoutAlignSelf === 'STRETCH'
  })
}

/**
 * Layers as they were before the edit, for one it moved to another parent placed in the new one:
 * else it would set out from somewhere it never was.
 */
function beforeEdit(graph: SceneGraph, change: DocumentChange) {
  const parents = new Map(
    change.children.before.flatMap(({ id, childIds }) => childIds.map((child) => [child, id]))
  )
  return (node: SceneNode, fields: Partial<SceneNode>): SceneNode => {
    const before = { ...node, ...fields }
    const parentId = parents.get(node.id)
    if (!parentId || !node.parentId || parentId === node.parentId) return before
    // Where it was went with the edit, too: it shows where it is now.
    if (!graph.getNode(parentId)) return { ...before, x: node.x, y: node.y }
    const was = graph.getAbsolutePosition(parentId)
    const is = graph.getAbsolutePosition(node.parentId)
    return { ...before, x: before.x + was.x - is.x, y: before.y + was.y - is.y }
  }
}

/** A frame whose layers can be drawn after it: nothing makes it and them one picture. */
function opens(graph: SceneGraph, node: SceneNode): boolean {
  return (
    CONTAINERS.has(node.type) &&
    node.childIds.length > 0 &&
    node.opacity === 1 &&
    node.effects.every((effect) => !effect.visible) &&
    node.childIds.every((id) => graph.getNode(id)?.isMask !== true)
  )
}

/** The new layers to draw one by one, in document order, outer frames opened first. */
function newUnits(graph: SceneGraph, roots: readonly SceneNode[], isNew: (id: string) => boolean) {
  const opened = new Set<string>()
  const queue = [...roots]
  let count = roots.length
  for (const node of queue) {
    if (!opens(graph, node)) continue
    const children = graph.getChildren(node.id).filter((child) => child.visible && isNew(child.id))
    if (count + children.length > MAX_NEW_UNITS) continue
    opened.add(node.id)
    count += children.length
    for (const child of children) queue.push(child)
  }
  const units: { node: SceneNode; open: boolean }[] = []
  const walk = (node: SceneNode) => {
    const open = opened.has(node.id)
    units.push({ node, open })
    if (!open) return
    for (const child of graph.getChildren(node.id)) {
      if (child.visible && isNew(child.id)) walk(child)
    }
  }
  for (const root of roots) walk(root)
  return units
}

function isLight(paint: Fill): boolean {
  const { r, g, b } = paint.color
  return paint.type === 'SOLID' && r * 0.21 + g * 0.72 + b * 0.07 > LIGHT
}

/** What a new layer starts from: a text from nothing, a box from its corner, the rest unseen. */
function newFrom(
  { node, open }: { node: SceneNode; open: boolean },
  scale: number
): Partial<SceneNode> {
  const legible = node.fontSize * scale >= SMALLEST_TYPE_PX
  if (node.type === 'TEXT' && node.text && !node.textPathData && legible) return { text: '' }
  if (!(open || node.childIds.length === 0) || !followsBox(node) || node.type === 'TEXT')
    return { opacity: 0 }
  const from: Partial<SceneNode> = { width: 1, height: 1 }
  if (node.type !== 'ELLIPSE') {
    if (node.cornerRadius > 0) from.cornerRadius = 0
    if (node.independentCorners) {
      Object.assign(from, {
        topLeftRadius: 0,
        topRightRadius: 0,
        bottomRightRadius: 0,
        bottomLeftRadius: 0
      })
    }
  }
  const paints = node.fills.filter(({ visible }) => visible)
  const small = Math.min(node.width, node.height) * scale <= MAX_BLANK_PX
  if (small && paints.length > 0 && !paints.every(isLight)) from.fills = [BLANK]
  return from
}

/**
 * Whether a new layer has anything of its own to draw: a bare frame leaves the time to its layers,
 * and a text still empty to what will be written in it.
 */
function paints({ node, open }: { node: SceneNode; open: boolean }): boolean {
  if (node.type === 'TEXT') return node.text !== ''
  if (!open && (!CONTAINERS.has(node.type) || node.childIds.length > 0)) return true
  return [...node.fills, ...node.strokes].some((paint) => paint.visible)
}

/** `nodes` as they come in the document, outer and earlier ones first: the order a screen is read. */
function inDocumentOrder(graph: SceneGraph, nodes: readonly SceneNode[]): SceneNode[] {
  const pathOf = (node: SceneNode) => {
    const path: number[] = []
    for (let at: SceneNode | undefined = node; at?.parentId;) {
      const parent: SceneNode | undefined = graph.getNode(at.parentId)
      path.unshift(parent?.childIds.indexOf(at.id) ?? 0)
      at = parent
    }
    return path
  }
  return nodes
    .map((node) => ({ node, path: pathOf(node) }))
    .toSorted((a, b) => {
      const at = a.path.findIndex((index, depth) => index !== b.path.at(depth))
      return at === -1 ? a.path.length - b.path.length : a.path[at] - (b.path.at(at) ?? -1)
    })
    .map(({ node }) => node)
}

const actOf = (nodeId: string, from: Partial<SceneNode>, isNew = false): Act => ({
  nodeId,
  isNew,
  from,
  gestures: gesturesFor(from, isNew),
  followers: [],
  leaving: []
})

/** The layers that were there before the edit, or stand for ones that were, each as it was. */
function changedLayers(
  graph: SceneGraph,
  change: DocumentChange,
  replaced: ReadonlyMap<string, SceneNode>,
  created: ReadonlySet<string>
): { node: SceneNode; before: SceneNode }[] {
  const changed: { node: SceneNode; before: SceneNode }[] = []
  const updated = new Map(change.updated.map(({ id, fields }) => [id, fields?.before ?? {}]))
  // A layer moved to another parent may keep its place in it, and be somewhere else on the page.
  for (const { childIds } of change.children.after) {
    for (const id of childIds) if (!updated.has(id)) updated.set(id, {})
  }
  const beforeOf = beforeEdit(graph, change)
  for (const [id, fields] of updated) {
    const node = created.has(id) || replaced.has(id) ? undefined : graph.getNode(id)
    if (node) changed.push({ node, before: beforeOf(node, fields) })
  }
  for (const [id, before] of replaced) {
    const node = graph.getNode(id)
    if (node) changed.push({ node, before })
  }
  return changed
}

/** Hands the changed layers out: those the hand changes, and those the layout moves along. */
function castChanged(
  graph: SceneGraph,
  parts: readonly { node: SceneNode; from: Partial<SceneNode> }[],
  settles: boolean
): { led: Act[]; following: Follower[] } {
  const led: Act[] = []
  const following: Follower[] = []
  for (const { node, from } of parts) {
    const own = pick(
      from,
      (Object.keys(from) as (keyof SceneNode)[]).filter((field) => !PLACE_FIELDS.has(field))
    )
    if (laidOut(graph, node, from)) following.push({ nodeId: node.id, from })
    else if (settles) {
      const place = omit(from, Object.keys(own) as (keyof SceneNode)[])
      if (Object.keys(place).length > 0) following.push({ nodeId: node.id, from: place })
      if (Object.keys(own).length > 0) led.push(actOf(node.id, own))
    } else led.push(actOf(node.id, from))
  }
  const rest = led.splice(MAX_LED)
  const last = led.at(-1)
  if (last)
    appendAll(
      last.followers,
      rest.map(({ nodeId, from }) => ({ nodeId, from }))
    )
  return { led, following }
}

/** The act that takes away what the edit deleted, if any of it can be watched. */
function removal(
  graph: SceneGraph,
  leaving: LeavingLayer[],
  scope: PlaybackScope,
  areas: Rect[]
): Act[] {
  const watched = leaving.filter(({ layers: [root], parentId }) => {
    const parent = graph.getNode(parentId)
    if (!root.visible || root.isMask || !parent || !watchablePlace(graph, parent, scope))
      return false
    const { x, y } = graph.getAbsolutePosition(parentId)
    const { width, height } = root
    const place = { x: x + root.x, y: y + root.y, width, height }
    if (!seen(place, scope)) return false
    areas.push(place)
    return true
  })
  if (watched.length === 0) return []
  const [first] = watched
  return [{ ...actOf(first.layers[0].id, {}), gestures: ['remove'], leaving: watched }]
}

/**
 * How `change`, which the graph already holds, plays on screen; null when nothing of it can be
 * watched, or it is too large to.
 */
export function planEditPlayback(
  graph: SceneGraph,
  change: DocumentChange,
  scope: PlaybackScope
): EditPlayback | null {
  const scale = scope.scale ?? 1
  const pairs = pairReplaced(graph, change)
  const replaced = pairs.before
  for (const [id, was] of scope.drafted ?? []) replaced.set(id, was)
  const created = new Set(change.created.flatMap(({ id }) => (replaced.has(id) ? [] : [id])))

  const areas: Rect[] = []
  const parts = changedLayers(graph, change, replaced, created).flatMap(({ node, before }) => {
    const from = changedFields(node, before, node.fontSize * scale >= SMALLEST_TYPE_PX)
    if (Object.keys(from).length === 0 || !watchable(graph, node, scope, before)) return []
    appendAll(areas, placesOf(graph, node, before))
    return [{ node, from }]
  })
  const settles = scope.settles ?? false
  const { led, following } = castChanged(graph, parts.length <= MAX_CHANGED ? parts : [], settles)

  const acts = [...removal(graph, leavingLayers(graph, change, pairs), scope, areas), ...led]
  const isNew = (id: string) => created.has(id)
  const roots = change.created.flatMap(({ id }) => {
    const node = created.has(id) ? graph.getNode(id) : undefined
    if (!node || (node.parentId && created.has(node.parentId))) return []
    if (!watchable(graph, node, scope)) return []
    appendAll(areas, placesOf(graph, node))
    return [node]
  })
  if (roots.length <= MAX_NEW_UNITS) {
    for (const unit of newUnits(graph, inDocumentOrder(graph, roots), isNew)) {
      if (paints(unit)) acts.push(actOf(unit.node.id, newFrom(unit, scale), true))
    }
  }

  if (acts.length === 0 && following.length === 0) return null
  if (settles) return { acts, settling: following, areas }
  // With nothing for the hand to change itself, it moves the first of them.
  if (acts.length === 0) {
    const [first] = following.splice(0, 1)
    acts.push(actOf(first.nodeId, first.from))
  }
  // The rest makes room, or closes up, as the hand sets to work.
  appendAll(acts[0].followers, following)
  return { acts, settling: [], areas }
}
