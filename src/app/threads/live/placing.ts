import * as v from 'valibot'

import { isleOf, ISLE_PADDING, openIsle } from '@open-pencil/core'
import type { SceneGraph } from '@open-pencil/scene-graph'
import { getAxisAlignedWorldBounds } from '@open-pencil/scene-graph/coordinate'
import { computeBounds } from '@open-pencil/scene-graph/geometry'
import type { Rect, Vector } from '@open-pencil/scene-graph/primitives'
import type { ThreadRecord } from '@open-pencil/threads/protocol'

import type { EditorStore } from '@/app/editor/active-store'
import { commentPin, inheritedIsle, isleShift, placeAt, standingIsle } from '@/app/threads/isles'
import { mockUI } from '@/app/threads/mock/store'

import { inFront, threadPageFor } from './documents'
import { nearestFreeSpot } from './free-spot'
import type { ThreadsRoom } from './room'

/*
 * Where a thread's agent makes something new (fork, 03 §1.2 `place_thread`): on free canvas near
 * its thread's window, which moves to stand beside it, so the thread always shows where its work
 * is.
 */

/** Room between new work and the layers around it, their names included. */
const WORK_GAP = 100
/** Room between work and the window beside it, as a window stands beside its layer. */
const WINDOW_GAP = 24
/** The room a thread's window takes, at full zoom. */
const WINDOW = { width: 384, height: 520 }

const placeSchema = v.object({
  width: v.optional(v.number()),
  height: v.optional(v.number()),
  near_id: v.optional(v.string()),
  parent_id: v.optional(v.string())
})

/** Places given to threads' agents, kept from the others while the agent is at work there. */
const given = new WeakMap<ThreadsRoom, Map<string, { page: string; block: Rect }>>()

function boundsOf(graph: SceneGraph, id: string): Rect | null {
  const node = graph.getNode(id)
  return node ? getAxisAlignedWorldBounds(node, graph) : null
}

/** What a thread's window is placed from: its layer's top-right, its comment's pin, or neither. */
function windowBase(graph: SceneGraph, record: ThreadRecord): Vector | null {
  const anchor = record.anchors.at(0)
  if (anchor && graph.getNode(anchor)) {
    const bounds = graph.getAbsoluteBounds(anchor)
    return { x: bounds.x + bounds.width, y: bounds.y }
  }
  return record.origin.kind === 'comment' ? commentPin(graph, record.origin.thread) : null
}

const placeOf = (room: ThreadsRoom, record: ThreadRecord) =>
  mockUI.offsets.get(record.id) ?? room.places().get(record.id)

/**
 * Where a thread's work goes unless it says: the isle the thread belongs to, as `threadIsle` finds
 * it, else the one open. Null while isles are off for the person, or on another page than theirs.
 */
function workIsle(
  room: ThreadsRoom,
  { graph, state }: EditorStore,
  page: string,
  record: ThreadRecord
): string | null {
  if (page !== state.currentPageId || !state.isles) return null
  const own = inheritedIsle(
    record,
    ({ origin }) => (origin.kind === 'thread' ? room.thread(origin.thread) : null),
    (at) =>
      standingIsle(graph, page, {
        layer: at.anchors.at(0),
        comment: at.origin.kind === 'comment' ? at.origin.thread : undefined,
        place: placeOf(room, at)
      })
  )
  return own ?? openIsle(state)
}

/** Where a thread's window stands on the canvas, or null while it never opened. */
function windowPlace(room: ThreadsRoom, graph: SceneGraph, record: ThreadRecord): Vector | null {
  const offset = placeOf(room, record)
  const base = windowBase(graph, record)
  if (!offset && !base) return null
  const { dx, dy } = offset ?? { dx: WINDOW_GAP, dy: 0 }
  const from = base ?? isleShift(graph, offset ?? {})
  return { x: from.x + dx, y: from.y + dy }
}

function moveWindow(
  room: ThreadsRoom,
  graph: SceneGraph,
  record: ThreadRecord,
  to: Vector,
  isle: string | null
) {
  const base = windowBase(graph, record)
  const place = base ? { dx: to.x - base.x, dy: to.y - base.y } : placeAt(graph, to, isle)
  mockUI.offsets.set(record.id, place)
  room.setPlaces(new Map([[record.id, place]]))
}

/** Whether the person has the thread at hand: its window is the one in use, and in view. */
function isWatched(store: EditorStore, threadId: string): boolean {
  if (typeof document === 'undefined' || !inFront(store)) return false
  if (mockUI.focused !== threadId || !mockUI.openWindows.has(threadId)) return false
  const area = document.querySelector('[data-canvas-overlay="threads"]')?.getBoundingClientRect()
  const r = document.querySelector(`[data-thread-window="${threadId}"]`)?.getBoundingClientRect()
  if (!area || !r) return false
  return r.left < area.right && r.right > area.left && r.top < area.bottom && r.bottom > area.top
}

/** The bounds of the layer of `root` that `id` is, or is in; else its own. */
function boundsIn(graph: SceneGraph, root: string, id: string): Rect | null {
  let node = graph.getNode(id)
  while (node?.parentId && node.parentId !== root) node = graph.getNode(node.parentId)
  return boundsOf(graph, node?.id ?? id) ?? boundsOf(graph, id)
}

const rightOf = (box: Rect): Vector => ({ x: box.x + box.width + WORK_GAP, y: box.y })

const holds = (box: Rect, at: Vector) =>
  at.x >= box.x && at.x <= box.x + box.width && at.y >= box.y && at.y <= box.y + box.height

/** Where new work would best start, before looking at what is in the way. */
function wishFor(
  { room, graph, record }: { room: ThreadsRoom; graph: SceneGraph; record: ThreadRecord },
  work: { root: string; isle: Rect | null; near?: string; width: number; layers: Rect[] }
): Vector {
  const near = work.near ?? record.anchors.find((id) => graph.getNode(id))
  const beside = near ? boundsIn(graph, work.root, near) : null
  if (beside && (work.near || !work.isle || holds(work.isle, beside))) return rightOf(beside)
  const window = windowPlace(room, graph, record)
  // Left of the window, which then need not move.
  if (window && (!work.isle || holds(work.isle, window)))
    return { x: window.x - WINDOW_GAP - work.width, y: window.y }
  // Never opened: right of the window of the thread that started it.
  const starter = record.origin.kind === 'thread' ? room.thread(record.origin.thread) : null
  const started = starter ? windowPlace(room, graph, starter) : null
  if (started && !work.isle) return { x: started.x + WINDOW.width + WINDOW_GAP, y: started.y }
  if (work.layers.length > 0) return rightOf(computeBounds(work.layers))
  return work.isle
    ? { x: work.isle.x + ISLE_PADDING, y: work.isle.y + ISLE_PADDING }
    : { x: 0, y: 0 }
}

/**
 * `place_thread`: finds room for new work of a size and moves the thread's window beside it, or
 * moves the window beside a layer that is there already.
 */
export function placeThread(
  room: ThreadsRoom,
  store: EditorStore,
  record: ThreadRecord,
  args: unknown
): unknown {
  const input = v.parse(placeSchema, args)
  const { graph } = store
  const page = threadPageFor(record, graph, store.state.currentPageId)
  for (const id of [input.near_id, input.parent_id])
    if (id && (!graph.getNode(id) || graph.pageOf(id) !== page))
      return { error: `There is no layer "${id}" on this thread's page.` }

  const watched = isWatched(store, record.id)
  /** Stands the window beside work in `root`, to whose isle it then belongs. */
  const show = (window: Vector, beside: string) => {
    moveWindow(room, graph, record, window, isleOf(graph, page, beside))
    if (watched) mockUI.reveal = record.id
    return window
  }

  const { width, height } = input
  if (width === undefined || height === undefined) {
    const beside = input.near_id ? boundsOf(graph, input.near_id) : null
    if (!beside) return { error: 'Give width and height for new work, or near_id for a layer.' }
    given.get(room)?.delete(record.id)
    return {
      thread_window: show(
        { x: beside.x + beside.width + WINDOW_GAP, y: beside.y },
        input.near_id ?? page
      )
    }
  }

  const root = input.parent_id ?? workIsle(room, store, page, record) ?? page
  if (root !== page && graph.getNode(root)?.type !== 'SECTION')
    return { error: `Layer "${root}" is not an island or section.` }
  const isle = root === page ? null : boundsOf(graph, root)
  const layers = graph
    .getChildren(root)
    .filter((node) => node.visible && node.type !== 'CONNECTOR')
    .map((node) => getAxisAlignedWorldBounds(node, graph))
  const places = given.get(room) ?? new Map<string, { page: string; block: Rect }>()
  given.set(room, places)
  const others = [...places]
    .filter(([id, place]) => {
      if (id === record.id || place.page !== page) return false
      return room.thread(id)?.state === 'active'
    })
    .map(([, place]) => place.block)

  // The window's own room is kept free with the work's, so it covers no layer.
  const size = {
    width: width + WINDOW_GAP + WINDOW.width,
    height: Math.max(height, WINDOW.height)
  }
  const wish = wishFor({ room, graph, record }, { root, isle, near: input.near_id, width, layers })
  const at = nearestFreeSpot(size, wish, [...layers, ...others], WORK_GAP)
  places.set(record.id, { page, block: { ...at, ...size } })
  const thread_window = show({ x: at.x + width + WINDOW_GAP, y: at.y }, root)
  const from = isle ? graph.getAbsolutePosition(root) : { x: 0, y: 0 }
  return {
    parent_id: root,
    x: Math.round(at.x - from.x),
    y: Math.round(at.y - from.y),
    width,
    height,
    thread_window
  }
}
