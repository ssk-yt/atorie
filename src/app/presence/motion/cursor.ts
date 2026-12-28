import type { HandWork, PresenceCursor } from '@open-pencil/core/canvas'
import { screenToWorld } from '@open-pencil/core/geometry'
import type { Vector } from '@open-pencil/scene-graph/primitives'

import type { EditorStore } from '@/app/editor/active-store'
import { animationsEnabled } from '@/app/shell/motion'

import { CURSOR_GLIDE_MS, FOLLOW_GLIDE_MS, glideAt, retarget, type Glide } from './glide'

/** A cursor with the identity it keeps between updates, so it can glide rather than jump. */
export type TrackedCursor = PresenceCursor & { id: string }

interface ViewGlide {
  center: Glide
  fromZoom: number
  toZoom: number
  /** Applies one step; the registry marks it as following's own viewport change. */
  move: (x: number, y: number, zoom: number) => void
}

interface Motion {
  targets: TrackedCursor[]
  glides: Map<string, Glide>
  view: ViewGlide | null
  frame: number | null
  /** Cursors led by the edit they make rather than by where their owner points (fork). */
  steered: Map<string, Steered>
}

interface Steered {
  point: Vector
  /** What it is at, in place of what its owner has selected. */
  work: HandWork | null
  /** Once its edit is over, where the owner pointed then: the cursor stays until that moves. */
  left: { target: Vector | null } | null
}

const motions = new WeakMap<EditorStore, Motion>()

function motionOf(store: EditorStore): Motion {
  let motion = motions.get(store)
  if (!motion) {
    motion = { targets: [], glides: new Map(), view: null, frame: null, steered: new Map() }
    motions.set(store, motion)
  }
  return motion
}

function canAnimate(): boolean {
  return animationsEnabled.value && typeof requestAnimationFrame === 'function'
}

function schedule(store: EditorStore, motion: Motion): void {
  if (motion.frame !== null) return
  motion.frame = requestAnimationFrame(() => {
    motion.frame = null
    step(store, motion, performance.now())
  })
}

/** Draws every cursor where its glide is now, moves a following view, and asks for the next frame. */
function step(store: EditorStore, motion: Motion, now: number): void {
  let moving = false
  store.state.presenceCursors = motion.targets.map((cursor) => {
    const steered = motion.steered.get(cursor.id)
    if (steered) return { ...cursor, ...steered.point, selection: undefined, work: steered.work }
    const glide = motion.glides.get(cursor.id)
    if (!glide) return cursor
    const { point, done } = glideAt(glide, now)
    if (!done) moving = true
    return { ...cursor, x: point.x, y: point.y }
  })
  store.requestRepaint()
  const view = motion.view
  if (view) {
    const { point, done } = glideAt(view.center, now)
    const t = done ? 1 : (now - view.center.start) / view.center.duration
    // Zoom changes by ratio, so it eases evenly whether it doubles or halves.
    const zoom = view.fromZoom * (view.toZoom / view.fromZoom) ** Math.min(1, Math.max(0, t))
    view.move(point.x, point.y, zoom)
    if (done) motion.view = null
    else moving = true
  }
  if (moving) schedule(store, motion)
}

/**
 * Show people's and agents' cursors at `targets`. Each one glides from where it is drawn now;
 * a new one appears in place. With animations off, they move at once.
 */
export function showCursors(store: EditorStore, targets: TrackedCursor[]): void {
  const motion = motionOf(store)
  const now = performance.now()
  const animate = canAnimate()
  const ids = new Set(targets.map((cursor) => cursor.id))
  for (const id of motion.glides.keys()) if (!ids.has(id)) motion.glides.delete(id)
  for (const cursor of targets) {
    const to = { x: cursor.x, y: cursor.y }
    const steered = motion.steered.get(cursor.id)
    if (steered && !releases(steered, to)) continue
    if (steered) {
      motion.steered.delete(cursor.id)
      motion.glides.set(cursor.id, {
        from: steered.point,
        to: steered.point,
        start: now,
        duration: 0
      })
    }
    const previous = animate ? motion.glides.get(cursor.id) : undefined
    motion.glides.set(cursor.id, retarget(previous, to, now, CURSOR_GLIDE_MS))
  }
  motion.targets = targets
  step(store, motion, now)
}

/** Whether a cursor its edit left somewhere goes to `to`, as its owner points there anew. */
function releases({ left }: Steered, to: Vector): boolean {
  return left !== null && (left.target?.x !== to.x || left.target.y !== to.y)
}

/** Where the cursor `id` is drawn now, or null while it is not on the page shown. */
export function drawnCursor(store: EditorStore, id: string): Vector | null {
  const motion = motionOf(store)
  if (!motion.targets.some((cursor) => cursor.id === id)) return null
  const glide = motion.glides.get(id)
  return motion.steered.get(id)?.point ?? (glide ? glideAt(glide, performance.now()).point : null)
}

/** Draws the cursor `id` at `point`, at its `work`, whatever its owner points at, until `leaveCursor`. */
export function steerCursor(
  store: EditorStore,
  id: string,
  point: Vector,
  work: HandWork | null = null
): void {
  const motion = motionOf(store)
  motion.steered.set(id, { point, work, left: null })
  if (motion.targets.some((cursor) => cursor.id === id)) step(store, motion, performance.now())
}

/** Leaves the cursor `id` where it was steered to until its owner points somewhere else. */
export function leaveCursor(store: EditorStore, id: string): void {
  const motion = motionOf(store)
  const steered = motion.steered.get(id)
  if (!steered) return
  const target = motion.targets.find((cursor) => cursor.id === id)
  steered.left = { target: target ? { x: target.x, y: target.y } : null }
  steered.work = null
  step(store, motion, performance.now())
}

/** The world point at the center of the view. */
function viewCenter(store: EditorStore): Vector {
  return screenToWorld(store.state, store.viewportCanvasCenter())
}

/**
 * Pan the view so `point` is centered, at `zoom`, gliding there from where it looks now. `move`
 * applies each step. With animations off, the view moves at once.
 */
export function glideViewTo(
  store: EditorStore,
  point: Vector,
  zoom: number,
  move: (x: number, y: number, zoom: number) => void
): void {
  const motion = motionOf(store)
  if (!canAnimate()) {
    motion.view = null
    move(point.x, point.y, zoom)
    return
  }
  const now = performance.now()
  const current = motion.view
    ? { center: glideAt(motion.view.center, now).point, zoom: store.state.zoom }
    : { center: viewCenter(store), zoom: store.state.zoom }
  if (current.center.x === point.x && current.center.y === point.y && current.zoom === zoom) return
  motion.view = {
    center: { from: current.center, to: point, start: now, duration: FOLLOW_GLIDE_MS },
    fromZoom: current.zoom,
    toZoom: zoom,
    move
  }
  schedule(store, motion)
}

/** Stop a view glide in place, as when following ends. */
export function stopViewGlide(store: EditorStore): void {
  motionOf(store).view = null
}
