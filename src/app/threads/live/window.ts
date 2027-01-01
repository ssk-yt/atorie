import type { SceneGraph } from '@open-pencil/scene-graph'
import type { Vector } from '@open-pencil/scene-graph/primitives'
import type { ThreadRecord } from '@open-pencil/threads/protocol'

import type { EditorStore } from '@/app/editor/active-store'
import { commentPin, inheritedIsle, isleShift, placeAt, standingIsle } from '@/app/threads/isles'
import { mockUI } from '@/app/threads/mock/store'

import { inFront } from './documents'
import type { ThreadsRoom } from './room'

/*
 * A thread's window as its agent's tools see and move it (fork): from the thread's record, since
 * the document may be in a tab that shows none.
 */

/** Room between work and the window beside it, as a window stands beside its layer. */
export const WINDOW_GAP = 24
/** The room a thread's window takes, at full zoom. */
export const WINDOW = { width: 384, height: 520 }

/** What a thread's window is placed from: its layer's top-right, its comment's pin, or neither. */
export function windowBase(graph: SceneGraph, record: ThreadRecord): Vector | null {
  const anchor = record.anchors.at(0)
  if (anchor && graph.getNode(anchor)) {
    const bounds = graph.getAbsoluteBounds(anchor)
    return { x: bounds.x + bounds.width, y: bounds.y }
  }
  return record.origin.kind === 'comment' ? commentPin(graph, record.origin.thread) : null
}

const placeOf = (room: ThreadsRoom, record: ThreadRecord) =>
  mockUI.offsets.get(record.id) ?? room.places().get(record.id)

/** The isle a thread belongs to, as `threadIsle` finds it for the thread on screen. */
export function recordIsle(
  room: ThreadsRoom,
  graph: SceneGraph,
  page: string,
  record: ThreadRecord
): string | null {
  return inheritedIsle(
    record,
    ({ origin }) => (origin.kind === 'thread' ? room.thread(origin.thread) : null),
    (at) =>
      standingIsle(graph, page, {
        layer: at.anchors.at(0),
        comment: at.origin.kind === 'comment' ? at.origin.thread : undefined,
        place: placeOf(room, at)
      })
  )
}

/** Where a thread's window stands on the canvas, or null while it never opened. */
export function windowPlace(
  room: ThreadsRoom,
  graph: SceneGraph,
  record: ThreadRecord
): Vector | null {
  const offset = placeOf(room, record)
  const base = windowBase(graph, record)
  if (!offset && !base) return null
  const { dx, dy } = offset ?? { dx: WINDOW_GAP, dy: 0 }
  const from = base ?? isleShift(graph, offset ?? {})
  return { x: from.x + dx, y: from.y + dy }
}

export function moveWindow(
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
export function isWatched(store: EditorStore, threadId: string): boolean {
  if (typeof document === 'undefined' || !inFront(store)) return false
  if (mockUI.focused !== threadId || !mockUI.openWindows.has(threadId)) return false
  const area = document.querySelector('[data-canvas-overlay="threads"]')?.getBoundingClientRect()
  const r = document.querySelector(`[data-thread-window="${threadId}"]`)?.getBoundingClientRect()
  if (!area || !r) return false
  return r.left < area.right && r.right > area.left && r.top < area.bottom && r.bottom > area.top
}
