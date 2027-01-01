import { uniq } from 'es-toolkit'
import * as v from 'valibot'

import { ISLE_PADDING, islesOf, type Isle } from '@open-pencil/core'
import type { SceneGraph } from '@open-pencil/scene-graph'
import { getAxisAlignedWorldBounds } from '@open-pencil/scene-graph/coordinate'
import { computeBounds } from '@open-pencil/scene-graph/geometry'
import type { Rect, Vector } from '@open-pencil/scene-graph/primitives'
import type { ThreadRecord } from '@open-pencil/threads/protocol'

import type { EditorStore } from '@/app/editor/active-store'
import { holds } from '@/app/editor/isles/shown'
import { mockUI } from '@/app/threads/mock/store'

import { threadPageFor } from './documents'
import { nearestFreeSpot } from './free-spot'
import type { ThreadsRoom } from './room'
import {
  isWatched,
  moveWindow,
  recordIsle,
  WINDOW,
  WINDOW_GAP,
  windowBase,
  windowPlace
} from './window'

/*
 * Which isle threads belong to, for their agents (fork, 03 §1.2 `set_thread_island`): an agent
 * puts its own thread or others in an isle, or takes them out of theirs.
 */

const islandSchema = v.object({
  island_id: v.nullable(v.string()),
  thread_ids: v.optional(v.array(v.string()))
})

/** The isle a thread belongs to, by ID and name, as the thread tools give it. */
export function islandOf(
  room: ThreadsRoom,
  { graph, state }: EditorStore,
  record: ThreadRecord
): { id: string; name: string } | null {
  const page = threadPageFor(record, graph, state.currentPageId)
  const id = recordIsle(room, graph, page, record)
  return id ? { id, name: graph.getNode(id)?.name ?? '' } : null
}

function layersIn(graph: SceneGraph, parent: string): Rect[] {
  return graph
    .getChildren(parent)
    .filter((node) => node.visible && node.type !== 'CONNECTOR')
    .map((node) => getAxisAlignedWorldBounds(node, graph))
}

/** Where the other threads' windows stand on a page. */
function otherWindows(
  room: ThreadsRoom,
  { graph, state }: EditorStore,
  page: string,
  threadId: string
): Rect[] {
  return room
    .threads()
    .filter(
      (other) =>
        other.id !== threadId &&
        !other.archived &&
        threadPageFor(other, graph, state.currentPageId) === page
    )
    .flatMap((other) => {
      const at = windowPlace(room, graph, other)
      return at ? [{ ...at, ...WINDOW }] : []
    })
}

/** Where a window put in `isle` stands: where it is when that is inside, else beside what is there. */
function spotIn(
  room: ThreadsRoom,
  store: EditorStore,
  page: string,
  record: ThreadRecord,
  isle: Isle
): Vector {
  const { graph } = store
  const now = windowPlace(room, graph, record)
  if (now && holds(isle.bounds, now)) return now
  const layers = layersIn(graph, isle.id)
  const held = layers.length > 0 ? computeBounds(layers) : null
  const wish = held
    ? { x: held.x + held.width + WINDOW_GAP, y: held.y }
    : { x: isle.bounds.x + ISLE_PADDING, y: isle.bounds.y + ISLE_PADDING }
  const others = islesOf(graph, page).filter(({ id }) => id !== isle.id)
  const taken = [
    ...layers,
    ...others.map(({ bounds }) => bounds),
    ...otherWindows(room, store, page, record.id)
  ]
  return nearestFreeSpot(WINDOW, wish, taken, WINDOW_GAP)
}

/** Where a window taken out of its isle stands: the nearest spot clear of every isle and layer. */
function spotOutside(
  room: ThreadsRoom,
  store: EditorStore,
  page: string,
  record: ThreadRecord
): Vector {
  const { graph } = store
  const wish = windowPlace(room, graph, record) ?? { x: 0, y: 0 }
  const taken = [...layersIn(graph, page), ...otherWindows(room, store, page, record.id)]
  return nearestFreeSpot(WINDOW, wish, taken, WINDOW_GAP)
}

/** Why a thread cannot be put in `isle`, or taken out of its own with null; null when it can. */
function refusal(
  room: ThreadsRoom,
  graph: SceneGraph,
  page: string,
  record: ThreadRecord,
  isle: Isle | null
): string | null {
  if (isle && graph.pageOf(isle.id) !== page)
    return 'The island is on another page than the thread.'
  if (!windowBase(graph, record) || recordIsle(room, graph, page, record) === (isle?.id ?? null))
    return null
  const layer = record.anchors.at(0)
  return layer && graph.getNode(layer)
    ? `It is about layer "${layer}" and belongs to the island that layer is in: move the layer with edit_islands.`
    : 'It is about a comment and belongs to the island the comment is in.'
}

function isleNamed(graph: SceneGraph, id: string): Isle | null {
  const page = graph.getNode(id) ? graph.pageOf(id) : null
  return (page && islesOf(graph, page).find((isle) => isle.id === id)) || null
}

/** Puts one thread in `isle`, or in none; why it cannot be, or null once it is. */
function putThreadIn(
  room: ThreadsRoom,
  store: EditorStore,
  id: string,
  isle: Isle | null
): string | null {
  const { graph, state } = store
  const record = room.thread(id)
  if (!record) return 'There is no such thread.'
  const page = threadPageFor(record, graph, state.currentPageId)
  const reason = refusal(room, graph, page, record, isle)
  if (reason) return reason
  // What its layer or comment stands in is its isle already.
  if (windowBase(graph, record)) return null
  const watched = isWatched(store, id)
  const at = isle ? spotIn(room, store, page, record, isle) : spotOutside(room, store, page, record)
  moveWindow(room, graph, record, at, isle?.id ?? null)
  if (watched) mockUI.reveal = id
  return null
}

/** `set_thread_island`: puts threads in an isle, or takes them out of theirs. */
export function setThreadIsland(
  room: ThreadsRoom,
  store: EditorStore,
  caller: ThreadRecord,
  args: unknown
): unknown {
  const input = v.parse(islandSchema, args)
  const isle = input.island_id ? isleNamed(store.graph, input.island_id) : null
  if (input.island_id !== null && !isle)
    return { error: `There is no island "${input.island_id}"; list_islands gives them.` }

  const threads: string[] = []
  const refused: { id: string; reason: string }[] = []
  for (const id of uniq(input.thread_ids ?? [caller.id])) {
    const reason = putThreadIn(room, store, id, isle)
    if (reason) refused.push({ id, reason })
    else threads.push(id)
  }
  return refused.length > 0 ? { threads, refused } : { threads }
}
