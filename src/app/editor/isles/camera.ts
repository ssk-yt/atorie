import type { Rect } from '@open-pencil/scene-graph/primitives'

import type { EditorStore } from '@/app/editor/session'

export type View = { panX: number; panY: number; zoom: number }

const JUMP_MS = 180
/** Below this an isle too large for the canvas is read from its top rather than fitted whole. */
const READABLE_ZOOM = 0.55

/** Each document's camera on its way to an isle. By its graph, as the active store is a stand-in. */
const flights = new WeakMap<EditorStore['graph'], Promise<void>>()

/** Resolves once the camera has reached the isle it is on its way to, or was stopped. */
export async function isleArrival(store: EditorStore): Promise<void> {
  await flights.get(store.graph)
}

/** Takes a canvas's camera from isle to isle. */
export function createIsleCamera(store: EditorStore) {
  const { state } = store
  let flight = 0
  let heading: View | null = null
  let arrived: () => void = () => undefined

  /** Where the camera is, or is on its way to. */
  function view(): View {
    return heading ?? { panX: state.panX, panY: state.panY, zoom: state.zoom }
  }

  function stop() {
    flight++
    heading = null
    arrived()
  }

  function fly(to: View) {
    const from = { panX: state.panX, panY: state.panY, zoom: state.zoom }
    const id = ++flight
    heading = to
    arrived()
    flights.set(
      store.graph,
      new Promise((resolve) => {
        arrived = resolve
      })
    )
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
      else stop()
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

  return { fitted, fly, stop, view }
}
