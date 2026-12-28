import {
  createHand,
  ease,
  giveEdit,
  handBacklog,
  handLeaving,
  handValues,
  handWork,
  letGo,
  mixFields,
  moveHand,
  textCaret,
  withPlayedValues,
  type Draft,
  type EditPlayback,
  type Follower,
  type Hand,
  type PlayedValues,
  type Stage
} from '@open-pencil/core/canvas'
import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import type { Rect } from '@open-pencil/scene-graph/primitives'
import { appendAll } from '@open-pencil/std/arrays'

import type { EditorStore } from '@/app/editor/active-store'
import { drawnCursor, leaveCursor, steerCursor } from '@/app/presence/motion/cursor'
import { animationsEnabled } from '@/app/shell/motion'

/**
 * A frame this long after the last one is a slow one, and so many in a row end the playing. The
 * page does other work meanwhile, so it takes a second of them to tell that playing is too much.
 */
const SLOW_FRAME_MS = 50
const SLOW_FRAMES = 20
/** A hand goes on from where it was after a frame that took long, rather than skipping ahead. */
const MAX_STEP_MS = 50
/** How long edits show at once after playing one was too slow, unless the view zooms in. */
const REST_MS = 30_000
const REST_ZOOM = 1.5
/** An edit plays where each frame of it renders within this, or it would hold the page up. */
const MAX_REDRAW_MS = 16
/** What is begun goes on up to this, as costs vary, and leaving off halfway shows. */
export const MAX_BEGUN_REDRAW_MS = 60
/**
 * A hand with more to do than this works faster, by as much as it is behind: a whole screen is
 * made in some ten seconds, each layer in turn, and the last ones unhurried.
 */
const UNHURRIED_MS = 4000
/** Layers that find their place by themselves glide there. */
const SETTLE_MS = 240

interface Settling extends Follower {
  elapsed: number
}

/** Hands without a cursor of their own work under this name. */
const NOBODY = ''

export interface Player {
  graph: SceneGraph
  /** Each agent's hand, by its cursor. */
  hands: Map<string, Hand>
  settling: Settling[]
  /** What the last frame showed: once a new edit is in, only this tells where layers seem to be. */
  shown: PlayedValues
  /** New layers of edits still being made, out of sight until those are done. */
  held: Set<string>
  /** Agents' edits being made now. */
  editing: number
  /** Layers agents are still writing, by the call that will make them. */
  drafts: Map<string, Draft>
  /** What waits for a hand to finish, by its cursor. */
  waiting: Map<string, () => void>
  frame: number | null
  lastFrameAt: number
  slowFrames: number
  /** No edit plays before `until`, at `zoom` or not much closer than it. */
  rest: { until: number; zoom: number } | null
}

const players = new WeakMap<EditorStore, Player>()

const isPlaying = ({ hands, settling }: Player) => hands.size + settling.length > 0

export function playerFor(store: EditorStore): Player {
  let player = players.get(store)
  if (!player) {
    const created: Player = {
      graph: store.graph,
      hands: new Map(),
      settling: [],
      shown: new Map(),
      held: new Set(),
      editing: 0,
      drafts: new Map(),
      waiting: new Map(),
      frame: null,
      lastFrameAt: 0,
      slowFrames: 0,
      rest: null
    }
    player = created
    players.set(store, created)
    // What the person takes hold of is theirs: it shows as it is, as what a collaborator sets does.
    store.onEditorEvent('node:previewUpdated', (id) => forget(created, id))
    store.onEditorEvent('node:updated', (id) => {
      if ((!isPlaying(created) && created.drafts.size === 0) || created.editing > 0) return
      if (store.graph.isWritingOutsideEdits || store.state.selectedIds.has(id)) forget(created, id)
    })
  }
  if (player.graph !== store.graph) {
    player.graph = store.graph
    player.settling = []
    player.held.clear()
    player.drafts.clear()
    player.shown = new Map()
    endHands(store, player, [...player.hands.keys()])
  }
  return player
}

/** The layer shows as the document has it from here on. */
export function forget({ hands, settling, held, drafts }: Player, nodeId: string): void {
  held.delete(nodeId)
  for (const { moved } of drafts.values()) moved.delete(nodeId)
  for (const hand of hands.values()) letGo(hand, nodeId)
  const index = settling.findIndex((layer) => layer.nodeId === nodeId)
  if (index !== -1) settling.splice(index, 1)
}

export function canPlay(store: EditorStore): boolean {
  if (!animationsEnabled.value || typeof requestAnimationFrame !== 'function') return false
  // A hidden page draws no frames; back in view, it shows the document as it is.
  if ('document' in globalThis && document.hidden) return false
  return store.canvasRenderers.length > 0
}

function rests({ rest }: Player, zoom: number, now: number): boolean {
  return rest !== null && now < rest.until && zoom < rest.zoom * REST_ZOOM
}

/** About how long the canvas takes to draw `areas` again, in ms. */
export function redrawCost({ canvasRenderers }: EditorStore, areas: readonly Rect[]): number {
  const bounds = areas.map(({ x, y, width, height }) => ({
    minX: x,
    minY: y,
    maxX: x + width,
    maxY: y + height
  }))
  // The scene and what lies over it have a renderer each, and only the scene's keeps tiles.
  return canvasRenderers.reduce(
    (most, renderer) => Math.max(most, renderer.tiledScene.redrawCost(renderer, bounds)),
    0
  )
}

/**
 * Whether the canvas keeps up with `playback`. The hand works on one layer at a time, so a frame
 * draws one of its areas again rather than all of them.
 */
export function keepsUp(
  store: EditorStore,
  player: Player,
  { areas }: EditPlayback,
  begun: boolean
): boolean {
  if (rests(player, store.state.zoom, performance.now())) return false
  const limit = begun ? MAX_BEGUN_REDRAW_MS : MAX_REDRAW_MS
  return areas.every((area) => redrawCost(store, [area]) <= limit)
}

/** Runs `run`, which must not await, as though the document had the drafts in it. */
export function withDrafts<T>({ graph, drafts }: Player, run: (moved: PlayedValues) => T): T {
  const moved = new Map([...drafts.values()].flatMap((draft) => [...draft.moved]))
  const layers = [...drafts.values()].flatMap((draft) => draft.layers)
  return withPlayedValues(graph, moved, layers, () => run(moved))
}

function stageOf(store: EditorStore, player: Player): Stage {
  const { renderer } = store
  return {
    graph: player.graph,
    scale: store.state.zoom,
    ...(renderer && { caret: (node: SceneNode, index: number) => textCaret(renderer, node, index) })
  }
}

/** Has the hand of `cursor` make the edit `playback`, after those it is still making. */
export function play(
  store: EditorStore,
  player: Player,
  playback: EditPlayback,
  cursor = NOBODY
): void {
  if (!isPlaying(player)) {
    player.lastFrameAt = performance.now()
    player.slowFrames = 0
  }
  let hand = player.hands.get(cursor)
  if (!hand) {
    hand = createHand()
    hand.at = cursor === NOBODY ? null : drawnCursor(store, cursor)
    player.hands.set(cursor, hand)
  }
  const settling = giveEdit([...player.hands.values()], hand, playback, player.shown)
  const again = new Set(settling.map(({ nodeId }) => nodeId))
  player.settling = [
    ...player.settling.filter(({ nodeId }) => !again.has(nodeId)),
    ...settling.map((layer) => ({ ...layer, elapsed: 0 }))
  ]
  // At once, not with the next frame: that one must already draw the edit as it starts.
  if (player.frame !== null) cancelAnimationFrame(player.frame)
  step(store, player)
}

/** Calls `run` once the hand of `cursor` has made what it still has to, or now if that is nothing. */
export function afterPlaying(store: EditorStore, cursor: string, run: () => void): void {
  const player = players.get(store)
  if (player?.hands.has(cursor)) player.waiting.set(cursor, run)
  else run()
}

function endHands(store: EditorStore, player: Player, cursors: readonly string[]): void {
  for (const cursor of cursors) {
    player.hands.delete(cursor)
    if (cursor !== NOBODY) leaveCursor(store, cursor)
    const run = player.waiting.get(cursor)
    player.waiting.delete(cursor)
    run?.()
  }
}

/** Has the canvas draw what is played now and what is being written, without what is held back. */
export function show(store: EditorStore, player: Player): PlayedValues {
  const { graph, hands } = player
  const values = withDrafts(player, (moved) => {
    const played = new Map<string, Partial<SceneNode>>(moved)
    for (const { nodeId, from, elapsed } of player.settling) {
      const node = graph.getNode(nodeId)
      if (!node) continue
      const settled = mixFields(node, from, ease(elapsed / SETTLE_MS))
      played.set(nodeId, { ...played.get(nodeId), ...settled })
    }
    const stage = stageOf(store, player)
    for (const hand of hands.values()) handValues(stage, hand, played)
    return played
  })
  // One the person made meanwhile is selected, and is theirs to see.
  for (const id of player.held) {
    if (!store.state.selectedIds.has(id)) values.set(id, { opacity: 0 })
  }
  if (store.state.editingTextId) values.delete(store.state.editingTextId)
  const leaving = [...hands.values()].flatMap(handLeaving)
  for (const { layers } of player.drafts.values()) appendAll(leaving, layers)
  player.shown = values
  for (const { feedback } of store.canvasRenderers) {
    feedback.played = values
    feedback.leaving = leaving
  }
  store.requestRepaint()
  return values
}

function step(store: EditorStore, player: Player): void {
  player.frame = null
  const now = performance.now()
  const passed = now - player.lastFrameAt
  player.slowFrames = passed > SLOW_FRAME_MS ? player.slowFrames + 1 : 0
  player.lastFrameAt = now
  const slow = player.slowFrames >= SLOW_FRAMES
  if (slow) player.rest = { until: now + REST_MS, zoom: store.state.zoom }
  const stop = slow || store.graph !== player.graph
  if (stop) {
    player.settling = []
    endHands(store, player, [...player.hands.keys()])
    show(store, player)
    return
  }

  const ms = Math.min(passed, MAX_STEP_MS)
  for (const layer of player.settling) layer.elapsed += ms
  player.settling = player.settling.filter(({ elapsed }) => elapsed < SETTLE_MS)
  withDrafts(player, () => {
    const stage = { ...stageOf(store, player), shown: player.shown }
    for (const hand of player.hands.values()) {
      const rate = Math.max(1, handBacklog(stage, hand) / UNHURRIED_MS)
      moveHand(stage, hand, ms * rate)
    }
  })
  const values = show(store, player)
  withDrafts(player, () => {
    const stage = { ...stageOf(store, player), shown: values }
    for (const [cursor, hand] of player.hands) {
      if (cursor !== NOBODY && hand.at) steerCursor(store, cursor, hand.at, handWork(stage, hand))
    }
  })
  endHands(
    store,
    player,
    [...player.hands].flatMap(([cursor, { acts }]) => (acts.length === 0 ? [cursor] : []))
  )
  if (isPlaying(player)) player.frame ??= requestAnimationFrame(() => step(store, player))
}
