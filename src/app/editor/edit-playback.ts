import { isEmptyDocumentChange, type DocumentChange } from '@open-pencil/core'
import {
  planEditPlayback,
  playbackPoint,
  playedValues,
  PLAYBACK_LEAD_MS,
  stillLeaving,
  type EditPlayback,
  type PlayedValues
} from '@open-pencil/core/canvas'
import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import type { Vector } from '@open-pencil/scene-graph/primitives'

import type { EditorStore } from '@/app/editor/active-store'
import { drawnCursor, leaveCursor, steerCursor } from '@/app/presence/motion/cursor'
import { easeOutCubic } from '@/app/presence/motion/glide'
import { agentCursorId } from '@/app/presence/registry'
import { animationsEnabled } from '@/app/shell/motion'

/*
 * Playing agents' edits on the canvas (fork): the document takes an edit at once, and the canvas
 * shows it being made, led by the agent's cursor. The person's own edits and undo show at once, as
 * does everything while animations are off, on another page, or off screen.
 */

/** A frame this long after the last one is a slow one, and so many in a row end the playing. */
const SLOW_FRAME_MS = 50
const SLOW_FRAMES = 3
/** How long edits show at once after playing one was too slow, unless the view zooms in. */
const REST_MS = 60_000
const REST_ZOOM = 1.5
/** An edit plays where each frame of it renders within this, or it would hold the page up. */
const MAX_REDRAW_MS = 10

interface Playing {
  playback: EditPlayback
  startedAt: number
  /** The cursor that leads it, and where it was when the edit came. */
  cursor: string
  from: Vector | null
}

interface Player {
  graph: SceneGraph
  playing: Playing[]
  /** What the last frame showed: once a new edit is in, only this tells where layers seem to be. */
  shown: PlayedValues
  /** New layers of edits still being made, out of sight until those are done. */
  held: Set<string>
  frame: number | null
  lastFrameAt: number
  slowFrames: number
  /** No edit plays before `until`, at `zoom` or not much closer than it. */
  rest: { until: number; zoom: number } | null
}

const players = new WeakMap<EditorStore, Player>()

function playerOf(store: EditorStore): Player {
  let player = players.get(store)
  if (!player) {
    const created: Player = {
      graph: store.graph,
      playing: [],
      shown: new Map(),
      held: new Set(),
      frame: null,
      lastFrameAt: 0,
      slowFrames: 0,
      rest: null
    }
    player = created
    players.set(store, created)
    const drop = (id: string) => forget(created, id)
    // What the person takes hold of is theirs: it shows as it is.
    store.onEditorEvent('node:previewUpdated', drop)
  }
  return player
}

function forget({ playing, held }: Player, nodeId: string): void {
  held.delete(nodeId)
  for (const { playback } of playing) {
    playback.tracks = playback.tracks.filter((track) => track.nodeId !== nodeId)
  }
}

/**
 * Hands the layers that `next` changes over from the edits still playing: one already moving goes
 * on from where it is shown, and one still waiting to be drawn is drawn as it is by then.
 */
function takeOver(player: Player, next: EditPlayback, now: number): void {
  for (const { playback, startedAt } of player.playing) {
    const elapsed = now - startedAt
    const waiting = new Set(
      playback.tracks.flatMap((track) =>
        track.isNew && track.start > elapsed ? [track.nodeId] : []
      )
    )
    next.tracks = next.tracks.filter((track) => !waiting.has(track.nodeId))
    const taken = new Set(next.tracks.map((track) => track.nodeId))
    playback.tracks = playback.tracks.filter((track) => !taken.has(track.nodeId))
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
  }
}

function visibleRect({ state, getViewportSize }: EditorStore) {
  const { width, height } = getViewportSize()
  return {
    x: -state.panX / state.zoom,
    y: -state.panY / state.zoom,
    width: width / state.zoom,
    height: height / state.zoom
  }
}

/** Moves the cursor along with the edit, first over to where it begins. */
function leadCursor(
  store: EditorStore,
  { playback, cursor, from }: Playing,
  elapsed: number,
  values: PlayedValues
): void {
  const point = playbackPoint(store.graph, playback, elapsed, values)
  if (!point) return
  const k = from ? easeOutCubic(elapsed / PLAYBACK_LEAD_MS) : 1
  const start = from ?? point
  steerCursor(store, cursor, {
    x: start.x + (point.x - start.x) * k,
    y: start.y + (point.y - start.y) * k
  })
}

/** Has the canvas draw what is played now, and the layers held back left out. */
function show(store: EditorStore, player: Player, now: number): PlayedValues {
  const values = new Map<string, Partial<SceneNode>>()
  for (const { playback, startedAt } of player.playing) {
    playedValues(player.graph, playback, now - startedAt, values)
  }
  // One the person made meanwhile is selected, and is theirs to see.
  for (const id of player.held) {
    if (!store.state.selectedIds.has(id)) values.set(id, { opacity: 0 })
  }
  if (store.state.editingTextId) values.delete(store.state.editingTextId)
  const leaving = player.playing.flatMap(({ playback, startedAt }) =>
    stillLeaving(playback, now - startedAt)
  )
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
    ({ playback, startedAt }) => stop || now - startedAt >= playback.total
  )
  player.playing = player.playing.filter((entry) => !over.includes(entry))

  const values = show(store, player, now)
  for (const entry of player.playing) leadCursor(store, entry, now - entry.startedAt, values)
  for (const { cursor } of over) {
    if (!player.playing.some((entry) => entry.cursor === cursor)) leaveCursor(store, cursor)
  }
  if (player.playing.length > 0) schedule(store, player)
}

function schedule(store: EditorStore, player: Player): void {
  player.frame ??= requestAnimationFrame(() => step(store, player))
}

function canPlay(store: EditorStore): boolean {
  if (!animationsEnabled.value || typeof requestAnimationFrame !== 'function') return false
  // A hidden page draws no frames; back in view, it shows the document as it is.
  if ('document' in globalThis && document.hidden) return false
  return store.canvasRenderers.length > 0
}

function rests({ rest }: Player, zoom: number, now: number): boolean {
  return rest !== null && now < rest.until && zoom < rest.zoom * REST_ZOOM
}

/** Whether the canvas can draw what the edit changes again every frame. */
function cheapToPlay({ canvasRenderers }: EditorStore, { areas }: EditPlayback): boolean {
  const bounds = areas.map(({ x, y, width, height }) => ({
    minX: x,
    minY: y,
    maxX: x + width,
    maxY: y + height
  }))
  // The scene and what lies over it have a renderer each, and only the scene's keeps tiles.
  return canvasRenderers.every(
    (renderer) => renderer.tiledScene.redrawCost(renderer, bounds) <= MAX_REDRAW_MS
  )
}

function playerFor(store: EditorStore): Player {
  const player = playerOf(store)
  if (player.graph !== store.graph) {
    player.graph = store.graph
    player.playing = []
    player.held.clear()
    player.shown = new Map()
  }
  return player
}

/**
 * Keeps the layers an agent's edit makes out of sight until it ends: `render` waits for fonts
 * between making them and laying them out, and would show them heaped in a corner. Returns what
 * ends it, to call before the edit plays, or when it fails.
 */
export function holdAgentEdit(store: EditorStore): () => void {
  if (!canPlay(store)) return () => undefined
  const player = playerFor(store)
  const { graph } = player
  const mine = new Set<string>()
  const stop = graph.onNodeEvents({
    created: (node) => {
      // What a collaborator adds meanwhile shows; a layer in one held is out of sight with it.
      if (graph.isWritingOutsideEdits || node.type === 'CANVAS') return
      if (graph.closest(node.id, ({ id }) => mine.has(id))) return
      mine.add(node.id)
      player.held.add(node.id)
      show(store, player, performance.now())
    }
  })
  return () => {
    stop()
    if (mine.size === 0) return
    for (const id of mine) player.held.delete(id)
    mine.clear()
    if (store.graph === graph) show(store, player, performance.now())
  }
}

/**
 * Plays `change`, an edit the document just took from the agent `agentId`. Call it before the next
 * frame is drawn, or the edit is seen done before it plays.
 */
export function playAgentEdit(store: EditorStore, change: DocumentChange, agentId: string): void {
  if (isEmptyDocumentChange(change) || !canPlay(store)) return
  const { graph, state } = store
  const replays = store.renderer?.feedback.geoReplays
  const playback = planEditPlayback(graph, change, {
    pageId: state.currentPageId,
    view: visibleRect(store),
    scale: state.zoom,
    // A logo frame plays its own change (`geo-replay.ts`).
    skip: (id) =>
      id === state.editingTextId ||
      graph.closest(id, (node) => replays?.has(node.id) === true) !== undefined
  })
  const player = playerFor(store)
  const now = performance.now()
  if (!playback || rests(player, state.zoom, now) || !cheapToPlay(store, playback)) {
    // An earlier edit still playing on these layers would run on to where this one put them.
    for (const { id } of change.updated) forget(player, id)
    return
  }

  takeOver(player, playback, now)
  if (playback.tracks.length === 0) return
  if (player.playing.length === 0) {
    player.lastFrameAt = now
    player.slowFrames = 0
  }
  const cursor = agentCursorId(agentId)
  player.playing.push({ playback, startedAt: now, cursor, from: drawnCursor(store, cursor) })
  // At once, not with the next frame: that one must already draw the edit as it starts.
  if (player.frame !== null) cancelAnimationFrame(player.frame)
  step(store, player)
}
