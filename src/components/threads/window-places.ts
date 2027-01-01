import { watch, type ComputedRef } from 'vue'

import { onIsleMap, openIsle } from '@open-pencil/core'
import type { Vector } from '@open-pencil/scene-graph/primitives'

import type { EditorStore } from '@/app/editor/active-store'
import { commentPin, isleAt, isleShift, placeAt, threadIsle } from '@/app/threads/isles'
import {
  childrenOf,
  mockUI,
  threadAnchorId,
  threadById,
  type AnchoredGroup,
  type MockThread
} from '@/app/threads/mock/store'

/** A thread's window width, and the gap and step between a parent's window and its children's. */
const WINDOW_WIDTH = 384
const CHILD_GAP = 24
const CHILD_STEP = 48

/** Where each thread's floating window stands on the canvas, and what it stands beside. */
export function useWindowPlaces(
  store: EditorStore,
  groups: ComputedRef<AnchoredGroup[]>,
  viewCenter: () => Vector
) {
  /** The anchor group a thread's window stands beside, if it has one on this page. */
  function windowGroup(thread: MockThread) {
    const first = threadAnchorId(store, thread)
    return (
      groups.value.find((g) => g.nodeId === first) ??
      groups.value.find((g) => g.threads.includes(thread))
    )
  }

  /** The corner of the layer or the comment's pin a window stands beside; null on its own. */
  function beside(thread: MockThread): Vector | null {
    const group = windowGroup(thread)
    if (group) return { x: group.bounds.x + group.bounds.width, y: group.bounds.y }
    // An open isle leaves out the groups of the others, whose windows keep their places.
    const layer = threadAnchorId(store, thread)
    if (layer) {
      const bounds = store.graph.getAbsoluteBounds(layer)
      return { x: bounds.x + bounds.width, y: bounds.y }
    }
    return commentPin(store.graph, thread.originComment?.id)
  }

  /** What a window's offset is from: what it stands beside, or how far its isle has moved. */
  function windowBase(thread: MockThread): Vector {
    const at = beside(thread)
    if (at) return at
    // An isle dragged on the map takes its windows along on every frame.
    if (onIsleMap(store.state)) void store.state.renderVersion
    return isleShift(store.graph, mockUI.offsets.get(thread.id) ?? {})
  }

  /** Where a window's top-left stands on the canvas, or null while it has no place yet. */
  function windowPlace(thread: MockThread): Vector | null {
    const offset = mockUI.offsets.get(thread.id)
    if (!offset && !beside(thread)) return null
    const base = windowBase(thread)
    const { dx, dy } = offset ?? { dx: 24, dy: 0 }
    return { x: base.x + dx, y: base.y + dy }
  }

  /**
   * Where a thread one started stands at first: right of its parent's window, each next one a step
   * lower (fork: an orchestrator's threads opened wherever the view was).
   */
  function besideParent(thread: MockThread): Vector | null {
    const parent = thread.parent ? threadById(thread.parent) : undefined
    const at = parent ? windowPlace(parent) : null
    if (!parent || !at) return null
    const index = Math.max(
      0,
      childrenOf(parent.id).findIndex((child) => child.id === thread.id)
    )
    return { x: at.x + WINDOW_WIDTH + CHILD_GAP, y: at.y + index * CHILD_STEP }
  }

  /** Gives a window on its own a place; while isles are off, without saying which it is in. */
  function put(thread: MockThread, at: Vector, isle: string | null) {
    mockUI.offsets.set(
      thread.id,
      store.state.isles ? placeAt(store.graph, at, isle) : { dx: at.x, dy: at.y }
    )
  }

  // A window with neither a layer nor a pin to stand beside takes a place on the canvas the first
  // time it opens, beside its parent's or in the middle of the view, and keeps it, as anchored
  // windows do (the room shares it, `places.ts`), rather than the middle of whatever the view shows
  // later, which would slide it across the canvas on every zoom and pan. It belongs to its
  // parent's isle, or to the one it opens in.
  watch(
    () => [...mockUI.openWindows],
    (ids) => {
      for (const id of ids) {
        const thread = threadById(id)
        if (!thread || mockUI.offsets.has(id) || beside(thread)) continue
        const next = besideParent(thread)
        put(thread, next ?? viewCenter(), next ? threadIsle(store, thread) : openIsle(store.state))
      }
    },
    { immediate: true }
  )

  /** Stands a window at a point of the canvas: in the isle shown, or the one there on the map. */
  function putWindow(thread: MockThread, at: Vector) {
    const from = beside(thread)
    const { graph, state } = store
    const isle = openIsle(state) ?? (state.isles ? isleAt(graph, state.currentPageId, at) : null)
    if (from) mockUI.offsets.set(thread.id, { dx: at.x - from.x, dy: at.y - from.y })
    else put(thread, at, isle)
  }

  /** A window let go on the map belongs to the isle it is over, or to none. */
  function settleWindow(thread: MockThread) {
    const at = windowPlace(thread)
    if (at && onIsleMap(store.state) && !beside(thread)) putWindow(thread, at)
  }

  return { windowGroup, windowBase, putWindow, settleWindow }
}
