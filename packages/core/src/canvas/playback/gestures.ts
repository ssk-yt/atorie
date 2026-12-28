import type { SceneNode } from '@open-pencil/scene-graph'
import type { Vector } from '@open-pencil/scene-graph/primitives'

import { cornerRadii } from '#core/geometry/handles/shape'

import type { LeavingLayer } from './leaving'
import { mix, mixEffects, mixPaints, mixStrokes } from './paints'
import { typedText } from './text'

/*
 * What a hand does to one layer (fork): it drags a box out from its corner, pulls its edge, rounds
 * it by its corner, paints it, types its text. One gesture ends before the next begins, and the
 * layer only changes under the hand, so an edit reads as someone making it.
 */

export type GestureKind =
  /** Drags a new box out of its corner: a square first, then longer. */
  | 'draw'
  /** Pulls the edge or the corner that the edit moved. */
  | 'resize'
  | 'move'
  /** Drags the round handle inside a corner inwards, or back out. */
  | 'round'
  | 'paint'
  | 'type'
  /** Puts down what has no box to drag out: an icon, a component, a picture made of paths. */
  | 'place'
  | 'remove'

/** A layer that goes along with another's change, as its neighbours in an auto layout do. */
export interface Follower {
  nodeId: string
  from: Partial<SceneNode>
}

/** Everything the hand does to one layer in an edit. */
export interface Act {
  nodeId: string
  /** The edit made the layer, which stays out of sight until its turn. */
  isNew: boolean
  /** What the layer shows of the fields still to change; the rest it shows as the document has it. */
  from: Partial<SceneNode>
  gestures: GestureKind[]
  followers: Follower[]
  /** The deleted layers this act takes away. */
  leaving: LeavingLayer[]
}

const RADII = [
  'cornerRadius',
  'topLeftRadius',
  'topRightRadius',
  'bottomRightRadius',
  'bottomLeftRadius'
] as const
const PAINTS = ['fills', 'strokes', 'effects', 'opacity', 'fontSize'] as const
const PLACE = ['x', 'y', 'rotation'] as const
const SIZE = ['width', 'height'] as const
/** The fields that run from one value to another; what else an edit changes shows at once. */
export const PLAYED_FIELDS = [...PLACE, ...SIZE, ...RADII, ...PAINTS] as const
type PlayedField = (typeof PLAYED_FIELDS)[number] | 'text'

const FIELDS: Record<GestureKind, readonly PlayedField[]> = {
  draw: [...PLACE, ...SIZE],
  resize: [...PLACE, ...SIZE],
  move: PLACE,
  round: RADII,
  paint: PAINTS,
  // A text typed in a row moves along as the row makes room for it.
  type: ['text', ...PLACE],
  place: ['opacity'],
  remove: ['opacity']
}

const has = (from: Partial<SceneNode>, fields: readonly PlayedField[]) =>
  fields.some((field) => from[field] !== undefined)

/** The gestures that take a layer from `from` to what it holds, in the order a person makes them. */
export function gesturesFor(from: Partial<SceneNode>, isNew = false): GestureKind[] {
  const gestures: GestureKind[] = []
  if (has(from, SIZE)) gestures.push(isNew ? 'draw' : 'resize')
  else if (has(from, PLACE) && from.text === undefined) gestures.push('move')
  if (has(from, RADII)) gestures.push('round')
  if (isNew && from.opacity !== undefined) gestures.push('place')
  else if (has(from, PAINTS)) gestures.push('paint')
  if (from.text !== undefined) gestures.push('type')
  return gestures
}

/** Whether `act` still has to change one of `fields`, counted from its gesture `index`. */
export function stillChanges(act: Act, index: number, from: Partial<SceneNode>): boolean {
  return act.gestures
    .slice(index)
    .some((kind) => FIELDS[kind].some((field) => from[field] !== undefined))
}

/** Starts and stops gently, as a hand moves a handle. */
export function ease(t: number): number {
  const clamped = Math.min(1, Math.max(0, t))
  return clamped < 0.5 ? 2 * clamped ** 2 : 1 - (-2 * clamped + 2) ** 2 / 2
}

/** The turn from `from` to `to` degrees the short way round. */
function mixAngle(from: number, to: number, k: number): number {
  const turn = ((((to - from) % 360) + 540) % 360) - 180
  return from + turn * k
}

const NUMBERS = ['x', 'y', ...SIZE, 'opacity', ...RADII, 'fontSize'] as const

/** `fields` of the layer, `k` of the way from `from`. */
export function mixFields(
  node: SceneNode,
  from: Partial<SceneNode>,
  k: number,
  fields: readonly PlayedField[] = PLAYED_FIELDS
): Partial<SceneNode> {
  const values: Partial<SceneNode> = {}
  for (const field of NUMBERS) {
    const start = from[field]
    if (start !== undefined && fields.includes(field)) values[field] = mix(start, node[field], k)
  }
  const mixes = (field: PlayedField) => from[field] !== undefined && fields.includes(field)
  if (from.rotation !== undefined && mixes('rotation'))
    values.rotation = mixAngle(from.rotation, node.rotation, k)
  if (from.fills && mixes('fills')) values.fills = mixPaints(from.fills, node.fills, k)
  if (from.strokes && mixes('strokes')) values.strokes = mixStrokes(from.strokes, node.strokes, k)
  if (from.effects && mixes('effects')) values.effects = mixEffects(from.effects, node.effects, k)
  return values
}

/** A radius past what the box can show, as a pill's often is, would round it all at once. */
function mixRadii(node: SceneNode, from: Partial<SceneNode>, k: number): Partial<SceneNode> {
  const max = Math.min(node.width, node.height) / 2
  const values: Partial<SceneNode> = {}
  for (const field of RADII) {
    const start = from[field]
    if (start !== undefined)
      values[field] = k < 1 ? mix(Math.min(start, max), Math.min(node[field], max), k) : node[field]
  }
  return values
}

/** The square a box starts as takes at least this share of drawing it, however long the box. */
const SQUARE_SHARE = 0.3

function drawnSize({ width, height }: SceneNode, k: number): Partial<SceneNode> {
  const short = Math.min(width, height)
  const long = Math.max(width, height)
  const share = Math.max(SQUARE_SHARE, short / Math.max(1e-6, long))
  const side = mix(Math.min(1, short), short, Math.min(1, k / share))
  const length = k <= share ? side : mix(short, long, (k - share) / Math.max(1e-6, 1 - share))
  return width >= height ? { width: length, height: side } : { width: side, height: length }
}

/** What the layer shows once `progress` of the gesture `index` is done, and none after it. */
export function actValues(
  node: SceneNode,
  act: Act,
  index: number,
  progress: number
): Partial<SceneNode> {
  const values: Partial<SceneNode> = {}
  for (const [at, kind] of act.gestures.entries()) {
    if (at < index) continue
    const t = at === index ? progress : 0
    if (kind === 'type') Object.assign(values, typedText(node, act.from.text ?? '', t))
    if (kind === 'remove') values.opacity = node.opacity * (1 - ease(t))
    else if (kind === 'draw') Object.assign(values, drawnSize(node, ease(t)))
    else if (kind === 'round') Object.assign(values, mixRadii(node, act.from, ease(t)))
    else Object.assign(values, mixFields(node, act.from, ease(t), FIELDS[kind]))
  }
  return values
}

/** Typing, per character; deleting takes half of it. */
const CHARACTER_MS = 42
const MIN_TYPE_MS = 120
/** A long text is typed faster rather than for longer than this. */
const MAX_TYPE_MS = 1700

/** How long a gesture takes a hand in no hurry; `scale` is screen pixels per page unit. */
export function gestureMs(node: SceneNode, act: Act, kind: GestureKind, scale: number): number {
  const { from } = act
  const reach = (x = 0, y = 0) => Math.hypot(x, y) * scale
  switch (kind) {
    case 'draw':
      return 240 + Math.min(420, reach(node.width, node.height) * 0.5)
    case 'resize': {
      const [width, height] = [from.width ?? node.width, from.height ?? node.height]
      return 300 + Math.min(300, reach(node.width - width, node.height - height))
    }
    case 'move':
      return 260 + Math.min(400, reach(node.x - (from.x ?? node.x), node.y - (from.y ?? node.y)))
    case 'type': {
      const count = Math.max(node.text.length, (from.text ?? '').length)
      return Math.min(MAX_TYPE_MS, Math.max(MIN_TYPE_MS, count * CHARACTER_MS))
    }
    case 'round':
      return 420
    case 'paint':
      return act.isNew ? 180 : 320
    case 'place':
      return 160
    case 'remove':
      break
  }
  return 240
}

/** Where a text's caret is, in the text's own box. */
export type CaretOf = (node: SceneNode, index: number) => { x: number; y0: number; y1: number }

/** The corners by the side they are on, the one a box is dragged out by first. */
const CORNERS = {
  bottomRight: [1, 1],
  topRight: [1, 0],
  bottomLeft: [0, 1],
  topLeft: [0, 0]
} as const
type Corner = keyof typeof CORNERS

/** How far inside its corner the handle of a square one is, in screen pixels. */
const RADIUS_HANDLE_INSET = 8

/**
 * Where a box's radius handles are, in its own box: a little inside a square corner, and at the
 * middle of the arc of one as round as it gets, so that dragging one shows however small the radius.
 */
export function radiusHandles(node: SceneNode, scale: number): Record<Corner, Vector> {
  const { width, height } = node
  const max = Math.min(width, height) / 2
  const least = Math.min(RADIUS_HANDLE_INSET / scale, max)
  const radii = cornerRadii(node)
  const at = (corner: Corner) => {
    const inset = mix(least, max, max > 0 ? Math.min(radii[corner] / max, 1) : 0)
    const [right, bottom] = CORNERS[corner]
    return { x: right ? width - inset : inset, y: bottom ? height - inset : inset }
  }
  return {
    bottomRight: at('bottomRight'),
    topRight: at('topRight'),
    bottomLeft: at('bottomLeft'),
    topLeft: at('topLeft')
  }
}

/** The corner the hand rounds the layer by: one that changes, as a sheet's lower ones do not. */
export function heldCorner(node: SceneNode, from: Partial<SceneNode>): Corner {
  const after = cornerRadii(node)
  const before = cornerRadii({ ...node, ...from })
  const corners = Object.keys(CORNERS) as Corner[]
  return corners.find((corner) => before[corner] !== after[corner]) ?? 'bottomRight'
}

/** What the hand holds the layer by, where its gesture alone does not tell. */
export interface Hold {
  caret: ReturnType<CaretOf> | null
  corner: Corner
  /** Screen pixels per page unit. */
  scale: number
}

function pulled(node: SceneNode, from: Partial<SceneNode>, k: number): Vector {
  const { width, height } = node
  // The edge that stays is the one the other is pulled away from.
  const left = from.x !== undefined && Math.abs(node.x - from.x) > 0.01 && k < 1
  const top = from.y !== undefined && Math.abs(node.y - from.y) > 0.01 && k < 1
  const edge = (size: number, changes: boolean, starts: boolean) => {
    if (!changes) return size / 2
    return starts ? 0 : size
  }
  return {
    x: edge(width, from.width !== undefined, left && from.width !== undefined),
    y: edge(height, from.height !== undefined, top && from.height !== undefined)
  }
}

/** Where the hand is on the layer, in its own box, as it shows with the gesture `k` done. */
export function gesturePoint(
  node: SceneNode,
  act: Act,
  kind: GestureKind,
  k: number,
  { caret, corner, scale }: Hold
): Vector {
  const { width, height } = node
  if (kind === 'draw') return { x: width, y: height }
  if (kind === 'resize') return pulled(node, act.from, k)
  if (kind === 'round') return radiusHandles(node, scale)[corner]
  if (kind === 'type' && caret) return { x: caret.x, y: caret.y1 }
  return { x: width / 2, y: height / 2 }
}
