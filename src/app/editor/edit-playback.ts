import { isEmptyDocumentChange, type DocumentChange } from '@open-pencil/core'
import {
  draftAreas,
  draftChange,
  pairDrafted,
  planEditPlayback,
  type Draft
} from '@open-pencil/core/canvas'
import type { SceneNode } from '@open-pencil/scene-graph'
import type { Vector } from '@open-pencil/scene-graph/primitives'

import type { EditorStore } from '@/app/editor/active-store'
import {
  afterPlaying,
  canPlay,
  forget,
  keepsUp,
  MAX_BEGUN_REDRAW_MS,
  play,
  playerFor,
  redrawCost,
  show,
  withDrafts
} from '@/app/editor/playback/player'
import { agentCursorId } from '@/app/presence/registry'

/*
 * Playing agents' edits on the canvas (fork): the document takes an edit at once, and the canvas
 * shows the agent's cursor making it, one layer after another. What an agent is still writing is
 * made as it is written. The person's own edits and undo show at once, as does
 * everything while animations are off, on another page, or off screen.
 */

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
  { settles = false, drafted }: { settles?: boolean; drafted?: ReadonlyMap<string, SceneNode> } = {}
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
    settles,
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
      show(store, player)
    }
  })
  return () => {
    if (ended) return
    ended = true
    player.editing--
    stop()
    if (mine.size === 0) return
    for (const id of mine) player.held.delete(id)
    if (store.graph === graph) show(store, player)
  }
}

/**
 * Plays `change`, an edit the document just took from the agent `agentId`, after its edits still
 * playing; layers drawn already as the call `callId` was written go on from there. Call it before
 * the next frame is drawn, or the edit is seen done before it plays. Returns whether it plays.
 */
export function playAgentEdit(
  store: EditorStore,
  change: DocumentChange,
  agentId: string,
  callId?: string
): boolean {
  const player = playerFor(store)
  const draft = callId === undefined ? undefined : player.drafts.get(callId)
  if (callId !== undefined) player.drafts.delete(callId)
  const drafted = draft && pairDrafted(store.graph, change, draft)
  // What the hand has not made of the draft yet, it makes of the document's layers.
  const acts = [...player.hands.values()].flatMap((hand) => hand.acts)
  const now = (id: string) => drafted?.now.get(id) ?? id
  for (const layer of [...acts, ...acts.flatMap(({ followers }) => followers), ...player.settling])
    layer.nodeId = now(layer.nodeId)
  if (drafted) player.shown = new Map([...player.shown].map(([id, values]) => [now(id), values]))

  const showAsIs = () => {
    // An earlier edit still playing on these layers would run on to where this one put them.
    for (const { id } of change.updated) forget(player, id)
    if (draft) show(store, player)
    return false
  }
  if (isEmptyDocumentChange(change) || !canPlay(store)) return showAsIs()
  const playback = planFor(store, change, {
    settles: draft !== undefined,
    drafted: drafted?.before
  })
  if (!playback) {
    if (draft) show(store, player)
    // The hand may have some of the draft still to make.
    return draft !== undefined && player.hands.has(agentCursorId(agentId))
  }
  if (!keepsUp(store, player, playback, draft !== undefined)) return showAsIs()
  play(store, player, playback, agentCursorId(agentId))
  return true
}

/** Calls `run` once the agent has made on the canvas what the document has of it already. */
export function afterAgentEdits(store: EditorStore, agentId: string, run: () => void): void {
  afterPlaying(store, agentCursorId(agentId), run)
}

/**
 * Draws `next`, what the call `callId` has written so far, in place of what it had before, led by
 * the agent `agentId`. Returns what the canvas takes to draw it, in ms, and where it begins, or
 * null when it is not drawn: `playAgentEdit` shows it once it is made.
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
  const last = player.drafts.get(callId)
  const change = draftChange(graph, state.currentPageId, next, last)
  player.drafts.set(callId, next)
  const { areas, playback, at } = withDrafts(player, () => {
    const root = next.layers.at(0)?.layers[0].id
    return {
      areas: draftAreas(graph, next),
      playback: planFor(store, change, { settles: true }),
      at: root && graph.getNode(root) ? graph.getAbsolutePosition(root) : null
    }
  })
  const cost = redrawCost(store, areas)
  if (cost > MAX_BEGUN_REDRAW_MS) {
    dropAgentDraft(store, callId)
    return null
  }
  if (playback && keepsUp(store, player, playback, last !== undefined)) {
    play(store, player, playback, agentId === undefined ? undefined : agentCursorId(agentId))
  } else {
    // With nothing new to play, what is under way goes on.
    for (const { id } of playback ? change.updated : []) {
      if (!next.moved.has(id)) forget(player, id)
    }
    show(store, player)
  }
  return { cost, at }
}

/** Takes away what the call `callId` had written, if `draft` is still what it shows. */
export function dropAgentDraft(store: EditorStore, callId: string, draft?: Draft): void {
  const player = playerFor(store)
  const shown = player.drafts.get(callId)
  if (!shown || (draft && shown !== draft)) return
  player.drafts.delete(callId)
  show(store, player)
}
