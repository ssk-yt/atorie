import { isEmptyDocumentChange, type DocumentChange } from '@open-pencil/core'
import {
  draftAreas,
  draftChange,
  hurryDraft,
  newestDrafted,
  pairDrafted,
  planEditPlayback,
  type Draft
} from '@open-pencil/core/canvas'
import type { SceneNode } from '@open-pencil/scene-graph'
import type { Vector } from '@open-pencil/scene-graph/primitives'

import type { EditorStore } from '@/app/editor/active-store'
import {
  canPlay,
  forget,
  MAX_REDRAW_MS,
  play,
  playerFor,
  redrawCost,
  rests,
  show,
  withDrafts
} from '@/app/editor/playback/player'
import { agentCursorId } from '@/app/presence/registry'

/*
 * Playing agents' edits on the canvas (fork): the document takes an edit at once, and the canvas
 * shows it being made, led by the agent's cursor, one edit after another. What an agent is still
 * writing is drawn as it is written. The person's own edits and undo show at once, as does
 * everything while animations are off, on another page, or off screen.
 */

/** A draft is drawn, though without moving, where the canvas takes this long to draw it again. */
const MAX_DRAFT_REDRAW_MS = 60

function visibleRect({ state, getViewportSize }: EditorStore) {
  const { width, height } = getViewportSize()
  return {
    x: -state.panX / state.zoom,
    y: -state.panY / state.zoom,
    width: width / state.zoom,
    height: height / state.zoom
  }
}

function planFor(
  store: EditorStore,
  change: DocumentChange,
  drafted?: ReadonlyMap<string, SceneNode>
) {
  const { graph, state } = store
  const replays = store.renderer?.feedback.geoReplays
  return planEditPlayback(graph, change, {
    pageId: state.currentPageId,
    view: visibleRect(store),
    scale: state.zoom,
    // A logo frame plays its own change (`geo-replay.ts`).
    skip: (id) =>
      id === state.editingTextId ||
      graph.closest(id, (node) => replays?.has(node.id) === true) !== undefined,
    drafted
  })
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
  let ended = false
  player.editing++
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
    if (ended) return
    ended = true
    player.editing--
    stop()
    if (mine.size === 0) return
    for (const id of mine) player.held.delete(id)
    if (store.graph === graph) show(store, player, performance.now())
  }
}

/**
 * Plays `change`, an edit the document just took from the agent `agentId`, after its edits still
 * playing; layers drawn already as the call `callId` was written go on from there. Call it before
 * the next frame is drawn, or the edit is seen done before it plays.
 */
export function playAgentEdit(
  store: EditorStore,
  change: DocumentChange,
  agentId: string,
  callId?: string
): void {
  const player = playerFor(store)
  const draft = callId === undefined ? undefined : player.drafts.get(callId)
  if (callId !== undefined) player.drafts.delete(callId)
  const showAsIs = () => {
    // An earlier edit still playing on these layers would run on to where this one put them.
    for (const { id } of change.updated) forget(player, id)
    if (draft) show(store, player, performance.now())
  }
  if (isEmptyDocumentChange(change) || !canPlay(store)) return showAsIs()
  const playback = planFor(
    store,
    change,
    draft && pairDrafted(store.graph, change, draft, player.shown)
  )
  if (
    !playback ||
    rests(player, store.state.zoom, performance.now()) ||
    redrawCost(store, playback.areas) > MAX_REDRAW_MS
  )
    return showAsIs()
  play(store, player, playback, agentCursorId(agentId))
}

/**
 * Draws `next`, what the call `callId` has written so far, in place of what it had before, led by
 * the agent `agentId`. Returns what the canvas takes to draw it, in ms, and where the layer
 * written last ends, or null when it is not drawn: `playAgentEdit` shows it once it is made.
 */
export function drawAgentDraft(
  store: EditorStore,
  callId: string,
  next: Draft,
  agentId: string | undefined
): { cost: number; at: Vector | null } | null {
  if (!canPlay(store)) return null
  const player = playerFor(store)
  const { graph, state } = store
  const change = draftChange(graph, state.currentPageId, next, player.drafts.get(callId))
  player.drafts.set(callId, next)
  const { areas, playback, at } = withDrafts(player, () => {
    const newest = newestDrafted(next)
    const bounds = newest && graph.getNode(newest.id) && graph.getAbsoluteBounds(newest.id)
    return {
      areas: draftAreas(graph, next),
      playback: planFor(store, change),
      at: bounds ? { x: bounds.x + bounds.width, y: bounds.y + bounds.height } : null
    }
  })
  const now = performance.now()
  const cost = redrawCost(store, areas)
  if (cost > MAX_DRAFT_REDRAW_MS) {
    dropAgentDraft(store, callId)
    return null
  }
  if (playback && cost <= MAX_REDRAW_MS && !rests(player, state.zoom, now)) {
    const cursor = agentId === undefined ? undefined : agentCursorId(agentId)
    play(store, player, hurryDraft(playback), cursor, true)
  } else {
    for (const { id } of change.updated) {
      for (const { playback: earlier } of player.playing) {
        earlier.tracks = earlier.tracks.filter(({ nodeId }) => nodeId !== id)
      }
    }
    show(store, player, now)
  }
  return { cost, at }
}

/** Takes away what the call `callId` had written, if `draft` is still what it shows. */
export function dropAgentDraft(store: EditorStore, callId: string, draft?: Draft): void {
  const player = playerFor(store)
  const shown = player.drafts.get(callId)
  if (!shown || (draft && shown !== draft)) return
  player.drafts.delete(callId)
  show(store, player, performance.now())
}
