import type { Editor } from '@open-pencil/core'
import { planReplay } from '@open-pencil/core/canvas'
import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import { readGeoConstruction, type GeoConstruction } from '@open-pencil/scene-graph/geo-logo'

/*
 * Replaying changes to logo frames on the canvas (fork, docs/05 §4.9): when an agent's call or a
 * collaborator changes a logo frame's construction, the canvas draws the change in, guide by guide
 * and then the mark. The person's own edits and undo show at once. A frame off the page shown, off
 * screen, or too small to read shows its change at once too.
 */

/** A frame narrower than this on screen, in pixels, shows its change at once. */
const MIN_SCREEN_PX = 64

/** What each logo frame's construction was, as this tab last saw it; null for a frame without one. */
const known = new WeakMap<SceneGraph, Map<string, GeoConstruction | null>>()
/** Agent calls running on each graph. */
const agentCalls = new WeakMap<SceneGraph, number>()

function knownIn(graph: SceneGraph): Map<string, GeoConstruction | null> {
  let map = known.get(graph)
  if (!map) {
    map = new Map()
    known.set(graph, map)
  }
  return map
}

function remember(graph: SceneGraph, node: SceneNode): void {
  if (node.type === 'FRAME') knownIn(graph).set(node.id, readGeoConstruction(node) ?? null)
}

/**
 * Runs an agent's call on `graph`, whose changes to logo frames replay. The frame it names is
 * remembered first, so even a frame this tab has not seen change replays.
 */
export async function withAgentGeoEdits<T>(
  graph: SceneGraph,
  args: Record<string, unknown>,
  run: () => Promise<T>
): Promise<T> {
  const frame = typeof args.frame_id === 'string' ? graph.getNode(args.frame_id) : undefined
  if (frame && !knownIn(graph).has(frame.id)) remember(graph, frame)
  agentCalls.set(graph, (agentCalls.get(graph) ?? 0) + 1)
  try {
    return await run()
  } finally {
    agentCalls.set(graph, (agentCalls.get(graph) ?? 1) - 1)
  }
}

/** Whether `node` is on the page shown, on screen, and large enough there to watch. */
function watchable(editor: Editor, node: SceneNode): boolean {
  const { state, graph } = editor
  if (graph.pageOf(node.id) !== state.currentPageId) return false
  const at = graph.getAbsolutePosition(node.id)
  const width = node.width * state.zoom
  if (width < MIN_SCREEN_PX) return false
  const left = at.x * state.zoom + state.panX
  const top = at.y * state.zoom + state.panY
  const view = editor.getViewportSize()
  return (
    left < view.width && top < view.height && left + width > 0 && top + node.height * state.zoom > 0
  )
}

/** Follows the editor's logo frames and replays their changes; `pump` keeps the canvas drawing. */
export function followGeoReplays(editor: Editor, pump: () => void): void {
  const seed = (graph: SceneGraph) => {
    for (const node of graph.getAllNodes()) if (node.pluginData.length > 0) remember(graph, node)
  }
  seed(editor.graph)
  editor.onEditorEvent('graph:replaced', seed)
  editor.onEditorEvent('node:created', (node) => remember(editor.graph, node))
  editor.onEditorEvent('node:updated', (id, changes) => {
    if (!('pluginData' in changes)) return
    const graph = editor.graph
    const node = graph.getNode(id)
    if (node?.type !== 'FRAME') return
    const map = knownIn(graph)
    const seen = map.has(id)
    const before = map.get(id) ?? undefined
    const after = readGeoConstruction(node)
    map.set(id, after ?? null)
    if (!after || !seen) return
    const byAgent = (agentCalls.get(graph) ?? 0) > 0
    const byOthers = graph.isWritingOutsideEdits && !editor.undo.isReplaying
    if (!byAgent && !byOthers) return
    if (before && JSON.stringify(before) === JSON.stringify(after)) return
    if (!watchable(editor, node)) return
    const plan = planReplay(before, after)
    if (!plan || !editor.renderer) return
    editor.renderer.startGeoReplay(id, editor.state.currentPageId, plan)
    pump()
  })
}
