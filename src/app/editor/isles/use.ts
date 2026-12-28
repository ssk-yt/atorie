import { useEventListener } from '@vueuse/core'
import { isEqual } from 'es-toolkit'
import { computed, onScopeDispose, watch } from 'vue'

import {
  isleLinksOf,
  isleOf,
  islesOf,
  openIsle,
  resolveEditorProfile,
  type Isle
} from '@open-pencil/core'
import { computeBounds } from '@open-pencil/scene-graph/geometry'
import type { Rect } from '@open-pencil/scene-graph/primitives'

import type { EditorStore } from '@/app/editor/session'
import { presenceOf, refreshCursors } from '@/app/presence/registry'
import { appPreferences } from '@/app/settings/preferences/store'

import { keepIsleWhole } from './history'
import { createIsleMotion } from './motion'

type View = { panX: number; panY: number; zoom: number }

const JUMP_MS = 180
/** The document's own first view is placed before the map takes its place. */
const OPENING_MS = 60
/** Below this an isle too large for the canvas is read from its top rather than fitted whole. */
const READABLE_ZOOM = 0.55

export type IsleSide = 'left' | 'right' | 'top' | 'bottom'

/** The isles of the page a store shows. */
export function useIsles(store: EditorStore) {
  const isles = computed<Isle[]>((before) => {
    // A drag moves layers frame by frame without changing the scene until it ends, so the isles
    // are read on every redraw; one that moved nothing, as a pan, keeps what was there.
    void store.state.renderVersion
    void store.state.sceneVersion
    const now = store.state.isles ? islesOf(store.graph, store.state.currentPageId) : []
    return before && isEqual(before, now) ? before : now
  })
  const links = computed(() => {
    void store.state.sceneVersion
    return store.state.isles ? isleLinksOf(store.graph, store.state.currentPageId) : []
  })
  const current = computed(
    () => isles.value.find((isle) => isle.id === openIsle(store.state)) ?? null
  )
  /** The isles joined to the open one by a line, and the nearest on either side of it. */
  const neighbours = computed(() => {
    const here = current.value
    if (!here) return []
    const beside = (side: IsleSide) =>
      isles.value
        .filter((isle) => isle.id !== here.id && sideOf(here.bounds, isle.bounds) === side)
        .sort((a, b) => gapTo(here.bounds, a.bounds) - gapTo(here.bounds, b.bounds))[0]?.id
    const nearest = new Set([beside('left'), beside('right')])
    const linked = new Set(
      links.value.flatMap(({ from, to }) => {
        if (from === here.id) return [to]
        return to === here.id ? [from] : []
      })
    )
    return isles.value
      .filter((isle) => linked.has(isle.id) || nearest.has(isle.id))
      .map((isle) => ({ isle, side: sideOf(here.bounds, isle.bounds) }))
  })
  return { isles, links, current, neighbours }
}

function sideOf(here: Rect, there: Rect): IsleSide {
  if (there.y + there.height <= here.y) return 'top'
  if (there.y >= here.y + here.height) return 'bottom'
  return there.x < here.x ? 'left' : 'right'
}

/** How far apart two boxes side by side are. */
function gapTo(here: Rect, there: Rect): number {
  return Math.max(there.x - here.x - here.width, here.x - there.x - there.width)
}

export function enterIsle(store: EditorStore, id: string | null) {
  store.state.isleId = id
}

/**
 * The isle each document was in before the one open now. By its graph, since the app's keys reach
 * the store through the active store's stand-in.
 */
const previousIsles = new WeakMap<EditorStore['graph'], string>()

/** Goes back to the isle open before this one; false when there is none, or isles are off. */
export function returnToPreviousIsle(store: EditorStore): boolean {
  const { state, graph } = store
  const previous = previousIsles.get(graph)
  if (!state.isles || !previous || previous === state.isleId || !graph.getNode(previous))
    return false
  enterIsle(store, previous)
  return true
}

/** Runs the isles of one canvas: when they show, where the camera goes, what keeps layers in. */
export function runIsles(store: EditorStore, active: () => boolean) {
  const { state } = store
  const views = new Map<string, View>()
  const motion = createIsleMotion(store)
  let flight = 0

  const wanted = computed(() => {
    void state.sceneVersion
    return (
      appPreferences.value.beta.isles &&
      state.documentKind === 'design' &&
      resolveEditorProfile(state).panels &&
      islesOf(store.graph, state.currentPageId).length > 0
    )
  })
  watch(
    [wanted, active],
    ([on, shown]) => {
      if (shown) state.isles = on
    },
    { immediate: true }
  )

  function fly(to: View) {
    const from = { panX: state.panX, panY: state.panY, zoom: state.zoom }
    const id = ++flight
    const { width, height } = store.getViewportSize()
    const centre = (view: View) => ({
      x: (width / 2 - view.panX) / view.zoom,
      y: (height / 2 - view.panY) / view.zoom
    })
    const [a, b] = [centre(from), centre(to)]
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const start = performance.now()
    const step = (now: number) => {
      if (id !== flight) return
      const t = still ? 1 : Math.min(1, Math.max(0, now - start) / JUMP_MS)
      const e = 1 - (1 - t) ** 3
      const zoom = from.zoom * (to.zoom / from.zoom) ** e
      // The centre follows the zoom, so the target grows in place rather than sliding past.
      const k =
        Math.abs(to.zoom - from.zoom) < 1e-6
          ? e
          : (1 / from.zoom - 1 / zoom) / (1 / from.zoom - 1 / to.zoom)
      store.centerOn(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, zoom)
      if (t < 1) requestAnimationFrame(step)
    }
    step(start)
  }

  function fitted(bounds: Rect, inside: boolean): View {
    const { width, height } = store.getViewportSize()
    const narrow = width < 600
    const x = narrow ? 28 : 48
    const [top, bottom] = narrow ? [96, 120] : [64, 88]
    const [w, h] = [width - x * 2, height - top - bottom]
    let zoom = Math.min(w / bounds.width, h / bounds.height, inside ? 1 : 4)
    if (inside && zoom < READABLE_ZOOM) {
      zoom = Math.max(zoom, Math.min(w / bounds.width, READABLE_ZOOM))
    }
    const tall = bounds.height * zoom > h + 1
    return {
      zoom,
      panX: x + (w - bounds.width * zoom) / 2 - bounds.x * zoom,
      panY: top + (tall ? 0 : (h - bounds.height * zoom) / 2) - bounds.y * zoom
    }
  }

  function mapView(): View | null {
    const all = islesOf(store.graph, state.currentPageId).map((isle) => isle.bounds)
    if (all.length === 0) return null
    return fitted(computeBounds(all), false)
  }

  watch(
    [() => openIsle(state), () => store.activePaneId.value] as const,
    ([id, pane], [from, paneBefore]) => {
      // Another pane shows an isle of its own, where that pane left it.
      if (!active() || !state.isles || pane !== paneBefore) return
      if (from) {
        motion.leave(from)
        views.set(from, { panX: state.panX, panY: state.panY, zoom: state.zoom })
        previousIsles.set(store.graph, from)
      }
      if (id) motion.enter(id)
      const outside = [...state.selectedIds].some(
        (node) => id && (node === id || isleOf(store.graph, state.currentPageId, node) !== id)
      )
      if (outside || !id) store.clearSelection()
      store.exitContainers()
      queueMicrotask(() => refreshCursors(store))
      // Following someone here moves the view itself, to where they are.
      if (presenceOf(store).moving) return
      const to = id ? (views.get(id) ?? fitted(store.graph.getAbsoluteBounds(id), true)) : mapView()
      if (to) fly(to)
    },
    { flush: 'sync' }
  )
  watch(
    [() => state.currentPageId, () => store.activePaneId.value] as const,
    ([, pane], [, paneBefore]) => {
      if (active() && pane === paneBefore) state.isleId = null
    }
  )
  // An isle someone else takes away leads back to the map; one they move is found again.
  const corner = computed(() => {
    void state.sceneVersion
    const id = openIsle(state)
    if (!id) return null
    const node = store.graph.getNode(id)
    return node ? `${node.x} ${node.y}` : 'gone'
  })
  watch(corner, (at) => {
    const id = openIsle(state)
    if (!at || !id || !active()) return
    if (at === 'gone') {
      state.isleId = null
      return
    }
    const isle = store.graph.getAbsoluteBounds(id)
    const { width, height } = store.getViewportSize()
    const [left, top] = [isle.x * state.zoom + state.panX, isle.y * state.zoom + state.panY]
    const seen =
      left < width &&
      top < height &&
      left + isle.width * state.zoom > 0 &&
      top + isle.height * state.zoom > 0
    if (!seen) fly(fitted(isle, true))
  })
  // The map opens on all of its isles once the document is shown.
  watch(
    () => state.isles && state.preparation === null && store.getViewportSize().width > 0,
    (ready) => {
      const to = ready && !state.isleId ? mapView() : null
      if (to) setTimeout(() => !state.isleId && fly(mapView() ?? to), OPENING_MS)
    },
    { immediate: true }
  )
  // A layer picked from a list, a search, or a comment opens the isle it is in.
  watch(
    () => state.selectedIds,
    (ids) => {
      const open = openIsle(state)
      const [first] = ids
      if (!active() || !open || !first) return
      const isle = isleOf(store.graph, state.currentPageId, first)
      if (isle !== open) state.isleId = isle
    }
  )

  keepIsleWhole(store, active)
  useEventListener(window, 'wheel', () => flight++, { capture: true, passive: true })
  onScopeDispose(() => {
    flight++
  })
}
