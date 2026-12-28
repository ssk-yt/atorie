import { isEqual, pick } from 'es-toolkit'

import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import type { Rect } from '@open-pencil/scene-graph/primitives'
import { appendAll } from '@open-pencil/std/arrays'

import type { DocumentChange } from '#core/editor/history/document-change'

import { leavingLayers, type LeavingLayer } from './leaving'
import { pairReplaced } from './pair'

/*
 * An agent's edit, played on the canvas (fork): layers move and resize from where they were, text
 * is typed in, and new layers are drawn one after another, with the agent's cursor at what is being
 * worked on. It only shows the edit; the document holds it already.
 */

/**
 * How a layer's part of an edit plays: its fields run from `from` to what it holds now; its text is
 * typed over `from.text`; a new layer is drawn from its corner, or fades in; a deleted one fades.
 */
export type PlaybackKind = 'change' | 'type' | 'grow' | 'fade' | 'leave'

export interface PlaybackTrack {
  nodeId: string
  kind: PlaybackKind
  /** Milliseconds from the start of the playback. */
  start: number
  end: number
  from: Partial<SceneNode>
  /** The edit made the layer, which stays out of sight until its turn. */
  isNew: boolean
}

export interface EditPlayback {
  tracks: PlaybackTrack[]
  /** The deleted layers that `leave` tracks fade. */
  leaving: LeavingLayer[]
  /** Where on the page it plays, before and after: what each of its frames draws again. */
  areas: Rect[]
  total: number
}

/** The cursor's way to the first layer, before anything changes. */
export const PLAYBACK_LEAD_MS = 180
const CHANGE_MS = 640
const GROW_MS = 320
const FADE_MS = 220
const LEAVE_MS = 280
/** Between the starts of two new layers, at most; all of them start within `SPREAD_MS`. */
const STEP_MS = 110
const SPREAD_MS = 1500
/** Typing: per character, and for a whole text at least and at most. */
const CHARACTER_MS = 28
const MIN_TYPE_MS = 160
const MAX_TYPE_MS = 900
/** Between the starts of two changed texts, at most; all of them start within `TEXTS_MS`. */
const TEXT_STEP_MS = 160
const TEXTS_MS = 800
/** New layers drawn one by one; past this, the rest of a frame's layers appear with it. */
const MAX_NEW_UNITS = 60
/** An edit that moves more layers than this shows at once. */
const MAX_CHANGED = 150

/** A layer smaller than this on screen, or a text with smaller type, shows its change at once. */
const SMALLEST_SEEN_PX = 16
const SMALLEST_TYPE_PX = 5

const SIZE_FIELDS = ['width', 'height'] as const
/** The fields that run from one value to another; what else an edit changes shows at once. */
const PLAYED_FIELDS = [
  'x',
  'y',
  ...SIZE_FIELDS,
  'rotation',
  'opacity',
  'cornerRadius',
  'topLeftRadius',
  'topRightRadius',
  'bottomRightRadius',
  'bottomLeftRadius',
  'fontSize',
  'fills',
  'strokes',
  'effects'
] as const satisfies readonly (keyof SceneNode)[]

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
  /** New layers the canvas showed already as they were written, each as it was shown. */
  drafted?: ReadonlyMap<string, SceneNode>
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
function changedTracks(node: SceneNode, before: SceneNode): Omit<PlaybackTrack, 'start' | 'end'>[] {
  const tracks: Omit<PlaybackTrack, 'start' | 'end'>[] = []
  const fields = PLAYED_FIELDS.filter(
    (field) =>
      !isEqual(node[field], before[field]) &&
      (followsBox(node) || !SIZE_FIELDS.some((size) => size === field))
  )
  if (fields.length > 0) {
    tracks.push({ nodeId: node.id, kind: 'change', from: pick(before, fields), isNew: false })
  }
  if (node.type === 'TEXT' && node.text !== before.text) {
    tracks.push({ nodeId: node.id, kind: 'type', from: { text: before.text }, isNew: false })
  }
  return tracks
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

function typingMs(before: string, after: string): number {
  const length = Math.max(before.length, after.length)
  return Math.min(MAX_TYPE_MS, Math.max(MIN_TYPE_MS, length * CHARACTER_MS))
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

function newKind({ node, open }: { node: SceneNode; open: boolean }): PlaybackKind {
  if (node.type === 'TEXT' && node.text && !node.textPathData) return 'type'
  const alone = open || node.childIds.length === 0
  return alone && followsBox(node) ? 'grow' : 'fade'
}

/** Whether a new layer has anything of its own to draw: a bare frame leaves the time to its layers. */
function paints({ node, open }: { node: SceneNode; open: boolean }): boolean {
  if (!open) return true
  return [...node.fills, ...node.strokes].some((paint) => paint.visible)
}

function newTracks(
  graph: SceneGraph,
  roots: readonly SceneNode[],
  isNew: (id: string) => boolean,
  begin: number
): PlaybackTrack[] {
  const units = newUnits(graph, roots, isNew).filter(paints)
  const step = Math.min(STEP_MS, SPREAD_MS / Math.max(1, units.length))
  return units.map((unit, index) => {
    const kind = newKind(unit)
    const start = begin + index * step
    const { id, text } = unit.node
    let duration = kind === 'grow' ? GROW_MS : FADE_MS
    if (kind === 'type') duration = typingMs('', text)
    const from = kind === 'type' ? { text: '' } : {}
    return { nodeId: id, kind, start, end: start + duration, from, isNew: true }
  })
}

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

/**
 * How `change`, which the graph already holds, plays on screen; null when nothing of it can be
 * watched, or it is too large to.
 */
export function planEditPlayback(
  graph: SceneGraph,
  change: DocumentChange,
  scope: PlaybackScope
): EditPlayback | null {
  const pairs = pairReplaced(graph, change)
  const replaced = pairs.before
  for (const [id, shown] of scope.drafted ?? []) replaced.set(id, shown)
  const created = new Set(change.created.flatMap(({ id }) => (replaced.has(id) ? [] : [id])))
  const changed = changedLayers(graph, change, replaced, created)

  const areas: Rect[] = []
  const legible = ({ fontSize }: SceneNode) => fontSize * (scope.scale ?? 1) >= SMALLEST_TYPE_PX
  const parts = changed.flatMap(({ node, before }) => {
    const found = changedTracks(node, before).filter(({ kind }) => kind !== 'type' || legible(node))
    if (found.length === 0 || !watchable(graph, node, scope, before)) return []
    appendAll(areas, placesOf(graph, node, before))
    return found
  })
  const moves = parts.filter(({ kind }) => kind === 'change')
  const texts = parts.filter(({ kind }) => kind === 'type')
  const tracks: PlaybackTrack[] = []
  if (moves.length <= MAX_CHANGED) {
    for (const part of moves) {
      tracks.push({ ...part, start: PLAYBACK_LEAD_MS, end: PLAYBACK_LEAD_MS + CHANGE_MS })
    }
  }
  if (texts.length <= MAX_CHANGED) {
    const step = Math.min(TEXT_STEP_MS, TEXTS_MS / Math.max(1, texts.length))
    for (const [index, part] of texts.entries()) {
      const start = PLAYBACK_LEAD_MS + index * step
      const text = graph.getNode(part.nodeId)?.text ?? ''
      tracks.push({ ...part, start, end: start + typingMs(part.from.text ?? '', text) })
    }
  }

  const leaving = leavingLayers(graph, change, pairs).filter(({ layers: [root], parentId }) => {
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
  for (const { layers } of leaving) {
    const [start, end] = [PLAYBACK_LEAD_MS, PLAYBACK_LEAD_MS + LEAVE_MS]
    tracks.push({ nodeId: layers[0].id, kind: 'leave', start, end, from: {}, isNew: false })
  }

  const isNew = (id: string) => created.has(id)
  const roots = change.created.flatMap(({ id }) => {
    const node = created.has(id) ? graph.getNode(id) : undefined
    if (!node || (node.parentId && created.has(node.parentId))) return []
    if (!watchable(graph, node, scope)) return []
    appendAll(areas, placesOf(graph, node))
    return [node]
  })
  if (roots.length <= MAX_NEW_UNITS) {
    // Layers already there make room first.
    const begin = PLAYBACK_LEAD_MS + (tracks.length > 0 ? CHANGE_MS / 2 : 0)
    appendAll(tracks, newTracks(graph, roots, isNew, begin))
  }
  if (tracks.length === 0) return null
  return { tracks, leaving, areas, total: tracks.reduce((last, { end }) => Math.max(last, end), 0) }
}
