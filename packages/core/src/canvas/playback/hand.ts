import { pick } from 'es-toolkit'

import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import type { Vector } from '@open-pencil/scene-graph/primitives'
import { appendAll } from '@open-pencil/std/arrays'

import { withPlayedValues } from './apply'
import {
  actValues,
  ease,
  gestureMs,
  gesturePoint,
  heldCorner,
  gesturesFor,
  mixFields,
  stillChanges,
  type Act,
  type CaretOf,
  type Follower,
  type GestureKind
} from './gestures'
import type { LeavingLayer } from './leaving'
import type { EditPlayback } from './plan'
import { typingIndex } from './text'

/** What layers show instead of what they hold, by layer. */
export type PlayedValues = ReadonlyMap<string, Partial<SceneNode>>

/**
 * The hand of one agent (fork): the edits it still has to make on the canvas, one gesture at a
 * time. Where it is follows from what the layer it works on shows, never the other way round.
 */
export interface Hand {
  acts: Act[]
  /** Which gesture of the first act it makes, or is on its way to. */
  gesture: number
  working: boolean
  /** Milliseconds into the way there, or into the gesture. */
  elapsed: number
  /** Where it set out from, and where it is, on the page. */
  from: Vector | null
  at: Vector | null
}

export const createHand = (): Hand => ({
  acts: [],
  gesture: 0,
  working: false,
  elapsed: 0,
  from: null,
  at: null
})

/** What a hand works in: `graph` as the document is, with the drafts in it. */
export interface Stage {
  graph: SceneGraph
  /** Screen pixels per page unit. */
  scale: number
  /** What else shows on the canvas now. */
  shown?: PlayedValues
  caret?: CaretOf
}

/** What the hand is doing, for the canvas to show around it. */
export interface HandWork {
  nodeId: string
  gesture: GestureKind
  /** It holds the layer, rather than being on its way to it. */
  holding: boolean
  /** Where the text goes in, on the page. */
  caret?: { x: number; y0: number; y1: number }
}

/** The hand's way from one place to the next: longer ways are gone faster. */
const travelMs = (distance: number) => (distance < 4 ? 0 : Math.min(420, 90 + 13 * distance ** 0.5))

function layerOf(graph: SceneGraph, act: Act): SceneNode | undefined {
  return graph.getNode(act.nodeId) ?? act.leaving[0]?.layers[0]
}

function progressOf(
  graph: SceneGraph,
  { acts: [act], gesture, working, elapsed }: Hand,
  scale: number
) {
  const node = layerOf(graph, act)
  const kind = act.gestures.at(gesture)
  if (!working || !node || !kind) return 0
  return Math.min(1, elapsed / gestureMs(node, act, kind, scale))
}

/** The deleted layers the hand has not taken away yet. */
export function handLeaving({ acts }: Hand): LeavingLayer[] {
  return acts.flatMap(({ leaving }) => leaving)
}

/** Adds what the hand's layers show, with the gesture under way `progress` done. */
function addValues(
  graph: SceneGraph,
  hand: Hand,
  progress: number,
  values: Map<string, Partial<SceneNode>>
): void {
  const add = (id: string, played: Partial<SceneNode>) =>
    values.set(id, { ...values.get(id), ...played })
  for (const [index, act] of hand.acts.entries()) {
    const current = index === 0
    const done = current ? (hand.gesture + progress) / Math.max(1, act.gestures.length) : 0
    for (const { nodeId, from } of act.followers) {
      const node = graph.getNode(nodeId)
      if (node) add(nodeId, mixFields(node, from, ease(done)))
    }
    const waits = !current || (hand.gesture === 0 && !hand.working)
    for (const { layers } of act.leaving) {
      if (current) add(layers[0].id, { opacity: layers[0].opacity * (1 - ease(done)) })
    }
    const node = act.leaving.length > 0 ? undefined : graph.getNode(act.nodeId)
    if (!node) continue
    if (act.isNew && waits) add(act.nodeId, { opacity: 0 })
    else add(act.nodeId, actValues(node, act, current ? hand.gesture : 0, current ? progress : 0))
  }
}

export function handValues(
  stage: Stage,
  hand: Hand,
  values = new Map<string, Partial<SceneNode>>()
): Map<string, Partial<SceneNode>> {
  if (hand.acts.length > 0)
    addValues(stage.graph, hand, progressOf(stage.graph, hand, stage.scale), values)
  return values
}

/** Where the hand is with the gesture under way `progress` done, and the caret it types at. */
function placeOf(stage: Stage, hand: Hand, progress: number) {
  const { graph } = stage
  const [act] = hand.acts
  const kind = act.gestures[hand.gesture]
  // Read before it shows the part typed so far.
  const made = graph.getNode(act.nodeId)
  const corner = made ? heldCorner(made, act.from) : 'bottomRight'
  const whole = kind === 'type' ? made : undefined
  const index = whole ? typingIndex(whole, act.from.text ?? '', progress) : 0
  const values = new Map(stage.shown)
  // Under its hand the layer shows as the gesture leaves it, seen or not.
  addValues(graph, { ...hand, working: true }, progress, values)
  return withPlayedValues(graph, values, handLeaving(hand), () => {
    const node = graph.getNode(act.nodeId)
    if (!node) return null
    const { x, y } = graph.getAbsolutePosition(node.id)
    const typed = whole && stage.caret ? stage.caret(node, index) : null
    const point = gesturePoint(node, act, kind, progress, {
      caret: typed,
      corner,
      scale: stage.scale
    })
    return {
      // A new box is dragged out of the corner the hand comes to.
      point: kind === 'draw' && progress === 0 ? { x, y } : { x: x + point.x, y: y + point.y },
      caret: typed && { x: x + typed.x, y0: y + typed.y0, y1: y + typed.y1 }
    }
  })
}

function nextGesture(hand: Hand): void {
  hand.gesture++
  hand.working = false
  hand.elapsed = 0
  hand.from = null
}

function nextAct(hand: Hand): void {
  hand.acts.shift()
  hand.gesture = -1
  nextGesture(hand)
}

/** Moves the hand on by `ms`. */
export function moveHand(stage: Stage, hand: Hand, ms: number): void {
  let left = ms
  while (hand.acts.length > 0) {
    const [act] = hand.acts
    const kind = act.gestures.at(hand.gesture)
    const node = layerOf(stage.graph, act)
    if (!kind || !node) {
      nextAct(hand)
      continue
    }
    if (!hand.working) {
      const to = placeOf(stage, hand, 0)?.point
      hand.from ??= hand.at
      const { from } = hand
      const way = from && to ? travelMs(Math.hypot(to.x - from.x, to.y - from.y) * stage.scale) : 0
      if (from && to && hand.elapsed + left < way) {
        hand.elapsed += left
        const k = ease(hand.elapsed / way)
        hand.at = { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k }
        return
      }
      left -= Math.max(0, way - hand.elapsed)
      hand.at = to ?? hand.at
      hand.working = true
      hand.elapsed = 0
    }
    const takes = gestureMs(node, act, kind, stage.scale)
    const ends = hand.elapsed + left >= takes
    const spent = ends ? takes - hand.elapsed : left
    hand.elapsed += spent
    hand.at = placeOf(stage, hand, hand.elapsed / takes)?.point ?? hand.at
    if (!ends) return
    left -= spent
    nextGesture(hand)
  }
}

/** What the hand is doing now, or null once it has nothing left to do. */
export function handWork(stage: Stage, hand: Hand): HandWork | null {
  const act = hand.acts.at(0)
  const gesture = act?.gestures.at(hand.gesture)
  if (!act || !gesture) return null
  const place =
    gesture === 'type' && hand.working
      ? placeOf(stage, hand, progressOf(stage.graph, hand, stage.scale))
      : null
  return {
    nodeId: act.nodeId,
    gesture,
    holding: hand.working,
    ...(place?.caret && { caret: place.caret })
  }
}

/** The way to a gesture, about: what the hand has to do is told apart from how far it goes. */
const WAY_MS = 160

/** About how long the hand still needs, unhurried. */
export function handBacklog({ graph, scale }: Stage, { acts }: Hand): number {
  let total = 0
  for (const act of acts) {
    const node = layerOf(graph, act)
    if (!node) continue
    total += WAY_MS
    for (const kind of act.gestures) total += gestureMs(node, act, kind, scale)
  }
  return total
}

/**
 * Has the hand's act on a layer, if it has one, go on to what the document holds now: one it has
 * not begun changes the layer from where it was all the same, and one under way goes on from what
 * shows. Returns whether the act takes care of `from`.
 */
function redirect(
  hand: Hand,
  nodeId: string,
  from: Partial<SceneNode>,
  shown: PlayedValues,
  always: boolean
): boolean {
  const index = hand.acts.findIndex((act) => act.nodeId === nodeId)
  const act = hand.acts.at(index)
  if (index === -1 || !act || act.leaving.length > 0) return false
  if (index > 0 || (hand.gesture === 0 && !hand.working)) {
    // One not drawn yet is drawn as the document has it by then.
    if (!act.isNew) {
      act.from = { ...from, ...act.from }
      act.gestures = gesturesFor(act.from)
    }
    return true
  }
  if (!always && !stillChanges(act, hand.gesture, from)) return false
  const kind = act.gestures.at(hand.gesture)
  const values = shown.get(nodeId) ?? {}
  // Its style comes with the text it is of.
  const { styleRuns: _runs, ...rest } = values
  const next: Act = { ...act, isNew: false, from: { ...from, ...rest }, gestures: [] }
  next.gestures = gesturesFor(next.from)
  hand.acts[0] = next
  const same = (a: GestureKind | undefined) => (a === 'draw' ? 'resize' : a)
  hand.gesture = 0
  hand.working = hand.working && same(kind) === next.gestures.at(0)
  hand.elapsed = 0
  hand.from = null
  return true
}

/** Takes a layer out of the hand's work: it shows as the document has it. */
export function letGo(hand: Hand, nodeId: string): void {
  for (const act of hand.acts) {
    act.followers = act.followers.filter((follower) => follower.nodeId !== nodeId)
  }
  const index = hand.acts.findIndex((act) => act.nodeId === nodeId)
  if (index === 0) nextAct(hand)
  else if (index > 0) hand.acts.splice(index, 1)
}

/**
 * Gives `hand` the edit `playback` to make after what it already has to. What any of `hands` has
 * still to do on the same layers goes on to where this edit puts them. Returns the layers that
 * settle by themselves, from where they show.
 */
export function giveEdit(
  hands: readonly Hand[],
  hand: Hand,
  playback: EditPlayback,
  shown: PlayedValues
): Follower[] {
  const from = ({ nodeId, from: before }: Follower): Partial<SceneNode> => ({
    ...before,
    ...pick(shown.get(nodeId) ?? {}, Object.keys(before) as (keyof SceneNode)[])
  })
  const taken = (follower: Follower, always: boolean) =>
    hands.some((other) => redirect(other, follower.nodeId, from(follower), shown, always))
  // It followed another change until now.
  const release = (id: string) => {
    for (const act of hands.flatMap(({ acts }) => acts))
      act.followers = act.followers.filter(({ nodeId }) => nodeId !== id)
  }
  const free = (followers: readonly Follower[]) =>
    followers.flatMap((follower) => {
      if (taken(follower, false)) return []
      const next = { nodeId: follower.nodeId, from: from(follower) }
      release(follower.nodeId)
      return [next]
    })
  for (const act of playback.acts) {
    const followers = free(act.followers)
    if (act.leaving.length > 0) {
      for (const { layers } of act.leaving) {
        for (const layer of layers) {
          Object.assign(layer, shown.get(layer.id))
          for (const other of hands) letGo(other, layer.id)
        }
      }
    } else if (taken(act, true)) {
      // The layers it takes along go with whatever the hand does last.
      const last = hand.acts.at(-1)
      if (last) appendAll(last.followers, followers)
      continue
    } else if (!act.isNew) {
      act.from = from(act)
      act.gestures = gesturesFor(act.from)
      release(act.nodeId)
    }
    hand.acts.push({ ...act, followers })
  }
  return free(playback.settling)
}
