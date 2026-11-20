/**
 * Eased camera moves for the threads mock: jumping to a thread, a notification, or a playing
 * animation glides there instead of cutting. Any instant viewport action (`zoomToBounds`,
 * `centerOn`) is measured, undone, and replayed over a few hundred milliseconds: the zoom
 * changes in log space, so zooming in and out feel alike, and a long trip pulls back a little
 * on the way, as a map does. Reduced motion, a wheel turn, or a press on the canvas ends it
 * at once, where it was heading.
 */
import type { EditorStore } from '@/app/editor/active-store'

type View = { zoom: number; cx: number; cy: number }

const MIN_MS = 320
const MAX_MS = 720
/** How far a long trip pulls back at its middle, at most (0.35 = to 65% of the zoom). */
const MAX_DIP = 0.35

let flight = 0

function reducedMotion() {
  return (
    document.documentElement.dataset.motion === 'off' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** The canvas area on screen; the threads overlay fills it. */
function canvasSize() {
  const area = document.querySelector('[data-canvas-overlay="threads"]')
  const r = area?.getBoundingClientRect()
  return r ? { width: r.width, height: r.height } : null
}

function current(store: EditorStore, width: number, height: number): View {
  const c = store.screenToCanvas(width / 2, height / 2)
  return { zoom: store.state.zoom, cx: c.x, cy: c.y }
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)

/**
 * Glides to wherever `jump` would put the camera. Resolves when it arrives (or is cut short),
 * so a caller can open a card or window once the view is still.
 */
export function flyTo(store: EditorStore, jump: () => void): Promise<void> {
  const size = canvasSize()
  if (!size || reducedMotion()) {
    jump()
    return Promise.resolve()
  }
  const from = current(store, size.width, size.height)
  jump()
  const to = current(store, size.width, size.height)
  // Back to the start, then travel; the jump already told us where it ends.
  store.centerOn(from.cx, from.cy, from.zoom)

  const id = ++flight
  const lowest = Math.min(from.zoom, to.zoom)
  const distance = Math.hypot(to.cx - from.cx, to.cy - from.cy) * lowest
  const ms = Math.min(MAX_MS, MIN_MS + distance / 4)
  const dip = Math.min(MAX_DIP, distance / (size.width * 4))
  const start = performance.now()

  return new Promise((resolve) => {
    const stop = () => {
      cleanup()
      if (flight === id) store.centerOn(to.cx, to.cy, to.zoom)
      resolve()
    }
    const cancel = () => {
      // The person took over: stay where the glide has got to.
      cleanup()
      flight++
      resolve()
    }
    const cleanup = () => {
      window.removeEventListener('wheel', cancel, true)
      document
        .querySelector('[data-canvas-overlay="threads"]')
        ?.parentElement?.removeEventListener('pointerdown', cancel, true)
    }
    window.addEventListener('wheel', cancel, { capture: true, passive: true })
    document
      .querySelector('[data-canvas-overlay="threads"]')
      ?.parentElement?.addEventListener('pointerdown', cancel, true)

    const frame = (now: number) => {
      if (flight !== id) return
      const t = Math.min(1, (now - start) / ms)
      const e = ease(t)
      const zoom =
        Math.exp(Math.log(from.zoom) + (Math.log(to.zoom) - Math.log(from.zoom)) * e) *
        (1 - dip * Math.sin(Math.PI * t))
      store.centerOn(from.cx + (to.cx - from.cx) * e, from.cy + (to.cy - from.cy) * e, zoom)
      if (t < 1) requestAnimationFrame(frame)
      else stop()
    }
    requestAnimationFrame(frame)
  })
}

/** `zoomToBounds` as a glide. */
export function flyToBounds(
  store: EditorStore,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  options?: { maxZoom?: number }
): Promise<void> {
  return flyTo(store, () => store.zoomToBounds(minX, minY, maxX, maxY, options))
}
