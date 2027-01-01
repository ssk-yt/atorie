import { nextTick } from 'vue'

import { isleOf, islesOf, openIsle } from '@open-pencil/core'
import type { SceneGraph } from '@open-pencil/scene-graph'
import { commentPosition, readComments } from '@open-pencil/scene-graph/comments'
import type { Vector } from '@open-pencil/scene-graph/primitives'

import type { EditorStore } from '@/app/editor/active-store'
import { isleArrival } from '@/app/editor/isles/camera'
import { holds } from '@/app/editor/isles/shown'
import { enterIsle } from '@/app/editor/isles/use'
import type { WindowPlace } from '@/app/threads/live/schema'
import {
  mockUI,
  openBeside,
  showThread,
  threadAnchorId,
  threadById,
  type MockThread
} from '@/app/threads/mock/store'

/*
 * Which isle a thread belongs to (fork, docs/08 §1): the one its layer or its comment is in now,
 * else the one its window was given or stands in, else that of the thread that started it. A
 * thread with none shows on the map.
 */

/** Where a comment's window stands from its pin. */
const PIN_OFFSET = { x: 24, y: -40 }

/** Where the window of a comment's thread is placed from, or null without the comment. */
export function commentPin(graph: SceneGraph, commentId: string | undefined): Vector | null {
  const comment = commentId && readComments(graph).find(({ id }) => id === commentId)
  if (!comment) return null
  const pin = commentPosition(graph, comment)
  return { x: pin.x + PIN_OFFSET.x, y: pin.y + PIN_OFFSET.y }
}

/** The isle of a page that a point is in. */
export function isleAt(graph: SceneGraph, pageId: string, at: Vector): string | null {
  return islesOf(graph, pageId).find(({ bounds }) => holds(bounds, at))?.id ?? null
}

/** How far both edges of a side went the same way: an isle that only grew stands where it was. */
function moved(near: number, far: number): number {
  if (near > 0 && far > 0) return Math.min(near, far)
  return near < 0 && far < 0 ? Math.max(near, far) : 0
}

/** How far the isle a window was placed in has moved since. */
export function isleShift(graph: SceneGraph, { isle }: Partial<WindowPlace>): Vector {
  if (!isle || !graph.getNode(isle.id)) return { x: 0, y: 0 }
  const now = graph.getAbsoluteBounds(isle.id)
  const [x, y] = [now.x - isle.x, now.y - isle.y]
  return {
    x: moved(x, x + now.width - isle.width),
    y: moved(y, y + now.height - isle.height)
  }
}

/** The place of a window on its own at a point of the canvas, belonging to `isleId` or to none. */
export function placeAt(graph: SceneGraph, at: Vector, isleId: string | null): WindowPlace {
  const place = { dx: at.x, dy: at.y }
  if (!isleId || !graph.getNode(isleId)) return { ...place, isle: null }
  const { x, y, width, height } = graph.getAbsoluteBounds(isleId)
  return { ...place, isle: { id: isleId, x, y, width, height } }
}

/**
 * The isle a thread's layer, comment, or window is in; null when it stands outside every isle, and
 * undefined for one that has none of them.
 */
export function standingIsle(
  graph: SceneGraph,
  pageId: string,
  on: { layer?: string | null; comment?: string; place?: WindowPlace }
): string | null | undefined {
  if (on.layer && graph.getNode(on.layer)) return isleOf(graph, pageId, on.layer)
  const pin = commentPin(graph, on.comment)
  if (pin) return isleAt(graph, pageId, { x: pin.x - PIN_OFFSET.x, y: pin.y - PIN_OFFSET.y })
  if (!on.place) return undefined
  if (on.place.isle === null) return null
  const given = on.place.isle?.id
  if (given && isleOf(graph, pageId, given) === given) return given
  return isleAt(graph, pageId, { x: on.place.dx, y: on.place.dy })
}

/** The isle the first of a thread and those that started it stands in, or null. */
export function inheritedIsle<Thread extends { id: string }>(
  thread: Thread,
  startedBy: (thread: Thread) => Thread | null | undefined,
  standsIn: (thread: Thread) => string | null | undefined
): string | null {
  const seen = new Set<string>()
  let at: Thread | null | undefined = thread
  while (at && !seen.has(at.id)) {
    seen.add(at.id)
    const isle = standsIn(at)
    if (isle !== undefined) return isle
    at = startedBy(at)
  }
  return null
}

export function threadIsle(store: EditorStore, thread: MockThread): string | null {
  const { graph, state } = store
  const page = thread.pageId && graph.getNode(thread.pageId) ? thread.pageId : state.currentPageId
  return inheritedIsle(
    thread,
    ({ parent }) => (parent ? threadById(parent) : null),
    (at) =>
      standingIsle(graph, page, {
        layer: threadAnchorId(store, at),
        comment: at.originComment?.id,
        place: mockUI.offsets.get(at.id)
      })
  )
}

/**
 * Opens the isle a thread belongs to, or the map for one that belongs to none, on its own page.
 */
export async function visitThreadIsle(store: EditorStore, thread: MockThread): Promise<void> {
  const { graph, state } = store
  const { pageId } = thread
  if (pageId && pageId !== state.currentPageId && graph.getNode(pageId)) {
    await store.switchPage(pageId)
    // A page opens on its map, once it is known whether it has one.
    await nextTick()
  }
  if (!state.isles) return
  const isle = threadIsle(store, thread)
  // One that only stands in the isle is given it, and so goes where the isle goes.
  const place = mockUI.offsets.get(thread.id)
  const alone = !threadAnchorId(store, thread) && !commentPin(graph, thread.originComment?.id)
  if (isle && alone && place && place.isle === undefined)
    mockUI.offsets.set(thread.id, placeAt(graph, { x: place.dx, y: place.dy }, isle))
  if (isle !== openIsle(state)) enterIsle(store, isle)
}

/** Shows a thread in its isle, or on the map: its tab when docked, else its window. */
export async function showThreadInIsle(store: EditorStore, thread: MockThread): Promise<void> {
  await visitThreadIsle(store, thread)
  await isleArrival(store)
  showThread(thread.id)
}

/** Opens a related thread beside the one it was opened from, or in its own isle if in another. */
export async function openRelatedThread(
  store: EditorStore,
  id: string,
  fromId: string
): Promise<void> {
  const thread = threadById(id)
  const here = openIsle(store.state)
  const elsewhere = thread && here && threadIsle(store, thread) !== here
  if (elsewhere) await showThreadInIsle(store, thread)
  else openBeside(id, fromId)
}
