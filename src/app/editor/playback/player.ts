import {
  playbackPoint,
  playedValues,
  PLAYBACK_LEAD_MS,
  stillLeaving,
  withPlayedValues,
  type Draft,
  type EditPlayback,
  type PlayedValues
} from '@open-pencil/core/canvas'
import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import type { Rect, Vector } from '@open-pencil/scene-graph/primitives'
import { appendAll, maxOf } from '@open-pencil/std/arrays'

import type { EditorStore } from '@/app/editor/active-store'
import { drawnCursor, leaveCursor, steerCursor } from '@/app/presence/motion/cursor'
import { easeOutCubic } from '@/app/presence/motion/glide'
import { animationsEnabled } from '@/app/shell/motion'

/** A frame this long after the last one is a slow one, and so many in a row end the playing. */
const SLOW_FRAME_MS = 50
const SLOW_FRAMES = 3
/** How long edits show at once after playing one was too slow, unless the view zooms in. */
const REST_MS = 60_000
const REST_ZOOM = 1.5
/** An edit plays where each frame of it renders within this, or it would hold the page up. */
export const MAX_REDRAW_MS = 10
/** An agent's edits play one after another, the next setting out as the last one settles. */
const OVERLAP_MS = 150
/** The canvas is never further behind the document than about this. */
const MAX_LAG_MS = 3000
/** What the furthest behind is hurried to, as a share of its time. */
const SHORTEST = 0.3

interface Playing {
  playback: EditPlayback
  /** When it sets out, which is still to come while the agent's edits before it play. */
  startedAt: number
  /** How fast it plays: faster the further the canvas is behind. */
  rate: number
  /** The cursor that leads it, if one does, and where that was when it set out. */
  cursor: string | undefined
  from?: Vector | null
}

export interface Player {
  graph: SceneGraph
  playing: Playing[]
  /** What the last frame showed: once a new edit is in, only this tells where layers seem to be. */
  shown: PlayedValues
  /** New layers of edits still being made, out of sight until those are done. */
  held: Set<string>
  /** Agents' edits being made now. */
  editing: number
  /** Layers agents are still writing, by the call that will make them. */
  drafts: Map<string, Draft>
  frame: number | null
  lastFrameAt: number
  slowFrames: number
  /** No edit plays before `until`, at `zoom` or not much closer than it. */
  rest: { until: number; zoom: number } | null
}

const players = new WeakMap<EditorStore, Player>()

export function playerFor(store: EditorStore): Player {
  let player = players.get(store)
  if (!player) {
    const created: Player = {
      graph: store.graph,
      playing: [],
      shown: new Map(),
      held: new Set(),
      editing: 0,
      drafts: new Map(),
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
      if (created.playing.length + created.drafts.size === 0 || created.editing > 0) return
      if (store.graph.isWritingOutsideEdits || store.state.selectedIds.has(id)) forget(created, id)
    })
  }
  if (player.graph !== store.graph) {
    player.graph = store.graph
    player.playing = []
    player.held.clear()
    player.drafts.clear()
    player.shown = new Map()
  }
  return player
}

export function forget({ playing, held, drafts }: Player, nodeId: string): void {
  held.delete(nodeId)
  for (const { moved } of drafts.values()) moved.delete(nodeId)
  for (const { playback } of playing) {
    playback.tracks = playback.tracks.filter((track) => track.nodeId !== nodeId)
  }
}

export function canPlay(store: EditorStore): boolean {
  if (!animationsEnabled.value || typeof requestAnimationFrame !== 'function') return false
  // A hidden page draws no frames; back in view, it shows the document as it is.
  if ('document' in globalThis && document.hidden) return false
  return store.canvasRenderers.length > 0
}

export function rests({ rest }: Player, zoom: number, now: number): boolean {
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

/** Runs `run`, which must not await, as though the document had the drafts in it. */
export function withDrafts<T>({ graph, drafts }: Player, run: (moved: PlayedValues) => T): T {
  const moved = new Map([...drafts.values()].flatMap((draft) => [...draft.moved]))
  const layers = [...drafts.values()].flatMap((draft) => draft.layers)
  return withPlayedValues(graph, moved, layers, () => run(moved))
}

const elapsedOf = ({ startedAt, rate }: Playing, now: number) => (now - startedAt) * rate

/**
 * Hands the layers that `next` changes over from the edits before it: one already moving goes on
 * from where it is shown, and one still waiting to be drawn is drawn as it is by then. Returns the
 * layers that are moving, which must not stop halfway to wait for `next`.
 */
function takeOver(player: Player, next: EditPlayback, now: number): Set<string> {
  const moving = new Set<string>()
  for (const entry of player.playing) {
    const { playback } = entry
    const elapsed = elapsedOf(entry, now)
    const waiting = new Set(
      playback.tracks.flatMap((track) =>
        track.isNew && track.start > elapsed ? [track.nodeId] : []
      )
    )
    next.tracks = next.tracks.filter((track) => !waiting.has(track.nodeId))
    const taken = new Set(next.tracks.map((track) => track.nodeId))
    for (const { nodeId, start, end } of playback.tracks) {
      if (taken.has(nodeId) && start <= elapsed && elapsed < end) moving.add(nodeId)
    }
    playback.tracks = playback.tracks.filter((track) => !taken.has(track.nodeId))
  }
  for (const track of next.tracks) {
    const values = player.shown.get(track.nodeId)
    if (!values) continue
    if (track.kind === 'change') track.from = { ...track.from, ...values, text: undefined }
    if (track.kind === 'type' && values.text !== undefined) track.from = { text: values.text }
  }
  // A layer deleted while it was still coming in fades from there.
  for (const { layers } of next.leaving) {
    for (const layer of layers) Object.assign(layer, player.shown.get(layer.id))
  }
  return moving
}

/** When an edit led by `cursor` sets out, and how fast it plays: after those already on the way. */
function turnOf({ playing }: Player, cursor: string | undefined, now: number) {
  const ahead = playing.filter(
    (entry) => entry.cursor === cursor && entry.playback.tracks.length > 0
  )
  const last = ahead.at(-1)
  if (cursor === undefined || !last) return { startedAt: now, rate: 1 }
  const settled = ahead.map(({ startedAt, playback, rate }) => startedAt + playback.total / rate)
  const lag = Math.max(0, maxOf(settled) - OVERLAP_MS - now)
  // Too far behind, it plays along with the last one waiting.
  if (lag >= MAX_LAG_MS) return { startedAt: Math.max(now, last.startedAt), rate: 1 / SHORTEST }
  return { startedAt: now + lag, rate: 1 / Math.max(SHORTEST, 1 - lag / MAX_LAG_MS) }
}

/** Plays `playback`, led by `cursor`: at once, or after the same cursor's edits on the way. */
export function play(
  store: EditorStore,
  player: Player,
  playback: EditPlayback,
  cursor: string | undefined,
  atOnce = false
): void {
  const now = performance.now()
  const moving = takeOver(player, playback, now)
  if (player.playing.length === 0) {
    player.lastFrameAt = now
    player.slowFrames = 0
  }
  const turn = atOnce ? { startedAt: now, rate: 1 } : turnOf(player, cursor, now)
  if (turn.startedAt > now && moving.size > 0) {
    const tracks = playback.tracks.filter(({ nodeId }) => moving.has(nodeId))
    playback.tracks = playback.tracks.filter(({ nodeId }) => !moving.has(nodeId))
    player.playing.push({
      playback: { ...playback, tracks, leaving: [] },
      startedAt: now,
      rate: 1,
      cursor: undefined
    })
  }
  if (playback.tracks.length > 0) player.playing.push({ playback, ...turn, cursor })
  // At once, not with the next frame: that one must already draw the edit as it starts.
  if (player.frame !== null) cancelAnimationFrame(player.frame)
  step(store, player)
}

/** Moves the cursor along with the edit, first over to where it begins. */
function leadCursor(store: EditorStore, entry: Playing, now: number, values: PlayedValues): void {
  const { playback, cursor } = entry
  const elapsed = elapsedOf(entry, now)
  if (cursor === undefined || elapsed < 0) return
  const point = playbackPoint(store.graph, playback, elapsed, values)
  if (!point) return
  entry.from ??= drawnCursor(store, cursor)
  const k = entry.from ? easeOutCubic(elapsed / PLAYBACK_LEAD_MS) : 1
  const start = entry.from ?? point
  steerCursor(store, cursor, {
    x: start.x + (point.x - start.x) * k,
    y: start.y + (point.y - start.y) * k
  })
}

/** Has the canvas draw what is played now and what is being written, without what is held back. */
export function show(store: EditorStore, player: Player, now: number): PlayedValues {
  const values = withDrafts(player, (moved) => {
    const played = new Map<string, Partial<SceneNode>>(moved)
    for (const entry of player.playing) {
      playedValues(player.graph, entry.playback, elapsedOf(entry, now), played)
    }
    return played
  })
  // One the person made meanwhile is selected, and is theirs to see.
  for (const id of player.held) {
    if (!store.state.selectedIds.has(id)) values.set(id, { opacity: 0 })
  }
  if (store.state.editingTextId) values.delete(store.state.editingTextId)
  const leaving = player.playing.flatMap((entry) =>
    stillLeaving(entry.playback, elapsedOf(entry, now))
  )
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
  player.slowFrames = now - player.lastFrameAt > SLOW_FRAME_MS ? player.slowFrames + 1 : 0
  player.lastFrameAt = now
  const slow = player.slowFrames >= SLOW_FRAMES
  if (slow) player.rest = { until: now + REST_MS, zoom: store.state.zoom }
  const stop = slow || store.graph !== player.graph
  const over = player.playing.filter(
    (entry) => stop || elapsedOf(entry, now) >= entry.playback.total
  )
  player.playing = player.playing.filter((entry) => !over.includes(entry))

  const values = show(store, player, now)
  withDrafts(player, () => {
    for (const entry of player.playing) leadCursor(store, entry, now, values)
  })
  for (const { cursor } of over) {
    if (cursor === undefined || player.playing.some((entry) => entry.cursor === cursor)) continue
    leaveCursor(store, cursor)
  }
  if (player.playing.length > 0) schedule(store, player)
}

function schedule(store: EditorStore, player: Player): void {
  player.frame ??= requestAnimationFrame(() => step(store, player))
}
