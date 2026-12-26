<script setup lang="ts">
import { isEqual, omit } from 'es-toolkit'
import { computed, nextTick, ref, watch, type ComponentPublicInstance } from 'vue'

import type { ViewportTransform } from '@open-pencil/core/geometry'
import type { Vector } from '@open-pencil/scene-graph/primitives'
import { useViewportKind } from '@open-pencil/vue/editor/viewport-kind'

import { useComments } from '@/app/comments/use'
import { useEditorStore } from '@/app/editor/active-store'
import { canvasToolbarRect } from '@/app/editor/canvas/obstacles'
import { threadsLive } from '@/app/threads/enabled'
import { useLiveThreads } from '@/app/threads/live/session'
import { flyToBounds } from '@/app/threads/mock/camera'
import { onFoldEnter, onFoldLeave } from '@/app/threads/mock/fold-motion'
import { MEMBERS } from '@/app/threads/mock/mentions'
import { mostUrgent } from '@/app/threads/mock/order'
import {
  bringToFront,
  childrenOf,
  dockThreadAt,
  mockUI,
  openThread,
  zIndexOf,
  threadAnchorId,
  threadById,
  STATE_LABEL,
  useAnchoredGroups,
  type MockThread,
  type MockThreadState
} from '@/app/threads/mock/store'
import { onWindowEnter, onWindowLeave } from '@/app/threads/mock/window-motion'
import Tip from '@/components/ui/overlay/Tip.vue'

import AnimBoardLayer from './AnimBoardLayer.vue'
import AnimConsoleWindow from './AnimConsoleWindow.vue'
import AnimRunningBar from './AnimRunningBar.vue'
import Avatar from './Avatar.vue'
import BadgeThreadList from './BadgeThreadList.vue'
import StateMark from './StateMark.vue'
import ThreadWindow from './ThreadWindow.vue'

/** Below the fold zoom (when tried), windows are tags of one line rather than shrunken windows. */
const folded = computed(
  () => mockUI.foldBelowZoom > 0 && placement.value.zoom < mockUI.foldBelowZoom
)
/**
 * A tag opens its window where it can be read, focused: the camera glides to the window's place
 * at full zoom, whether it stands beside a layer, by a comment's pin, or on its own (fork: one on
 * its own only came to the front, and stayed a tag), and where it was dragged to.
 */
function unfold(threadId: string, at: Vector) {
  mockUI.focused = threadId
  bringToFront(threadId)
  void flyToBounds(store, at.x - 384, at.y - 60, at.x + 456, at.y + 520, { maxZoom: 1 })
}

/** `scale(…)` for overlays that follow the canvas below the chosen zoom, or none. */
function overlayScale(zoom: number): string | undefined {
  const limit = mockUI.scaleBelowZoom
  return limit > 0 && zoom < limit ? `scale(${zoom / limit})` : undefined
}

const { canvasEl, drawn = null } = defineProps<{
  canvasEl: HTMLCanvasElement | null
  drawn?: ViewportTransform | null
}>()

const store = useEditorStore()
// Outside the mock, the list follows the open document's threads and the Companion.
if (threadsLive) useLiveThreads()
const comments = useComments()
const placement = computed<ViewportTransform>(() => drawn ?? store.state)
const groups = useAnchoredGroups(store)

/** The middle of what the canvas shows, for a window with neither a layer nor a pin to stand beside. */
function viewCenter() {
  const rect = canvasEl?.getBoundingClientRect()
  if (!rect) return { x: 0, y: 0 }
  const c = store.screenToCanvas(rect.width / 2 - 192, rect.height / 3)
  return { x: c.x, y: c.y }
}

function toLayer(x: number, y: number) {
  return { left: x * placement.value.zoom, top: y * placement.value.zoom }
}

/**
 * The layer under the pointer, held a moment after it leaves, so the pointer can travel from a
 * layer onto its badge (which straddles the corner) without the badge vanishing on the way.
 */
const hoveredNode = ref<string | null>(null)
const badgeHover = ref<string | null>(null)
const HOVER_LINGER_MS = 400
let lingerTimer: ReturnType<typeof setTimeout> | undefined
watch(
  () => store.state.hoveredNodeId,
  (id) => {
    clearTimeout(lingerTimer)
    if (id) hoveredNode.value = id
    else lingerTimer = setTimeout(() => (hoveredNode.value = null), HOVER_LINGER_MS)
  }
)

/** The nearest layer with threads at or above the one under the pointer: only its badge shows. */
const hoveredAnchor = computed(() => {
  const anchored = new Set(groups.value.map((g) => g.nodeId))
  for (let id = hoveredNode.value; id; id = store.graph.getNode(id)?.parentId ?? null) {
    if (anchored.has(id)) return id
  }
  return null
})

// Badges stay out of the way: they show for the selected layer, the one under the pointer, and
// one whose list is open, rather than on every layer with a thread all the time.
const badges = computed(() =>
  groups.value
    .map((group) => {
      const { bounds } = group
      const at = toLayer(bounds.x + bounds.width, bounds.y)
      const selected = store.state.selectedIds.has(group.nodeId)
      const active = group.threads.some((thread) => thread.state === 'active')
      const urgent = mostUrgent(group.threads)
      const shown =
        selected ||
        mockUI.listFor === group.nodeId ||
        badgeHover.value === group.nodeId ||
        hoveredAnchor.value === group.nodeId
      return { ...group, ...at, selected, active, urgent, shown }
    })
    .filter((badge) => badge.shown)
)

/** The badge's words, on hover: how many, and the most urgent state among them. */
function badgeTitle(count: number, urgent: MockThreadState) {
  return urgent === 'complete'
    ? `${count} 本のスレッド · すべて完了`
    : `${count} 本のスレッド · ${STATE_LABEL[urgent]}あり`
}

/** The layer an agent is touching right now, outlined so people see where it works. */
const working = computed(() => {
  void store.state.sceneVersion
  const out: {
    id: string
    left: number
    top: number
    width: number
    height: number
    color: string | null
    label: string | null
  }[] = []
  for (const group of groups.value) {
    for (const thread of group.threads) {
      if (thread.state !== 'active' || !thread.workingChild) continue
      const id = threadAnchorId(store, thread, thread.workingChild)
      if (!id) continue
      const b = store.graph.getAbsoluteBounds(id)
      const { left, top } = toLayer(b.x, b.y)
      // Someone else's agent: drawn in that person's colour (as their cursor is), and named.
      const runner =
        thread.runner && !thread.runner.mine
          ? MEMBERS.find((m) => m.id === thread.runner?.user)
          : undefined
      out.push({
        id,
        left,
        top,
        width: b.width * placement.value.zoom,
        height: b.height * placement.value.zoom,
        color: runner?.color ?? null,
        label: runner ? `${thread.agent.name} · ${runner.name}` : null
      })
    }
  }
  return out
})

const { isMobile } = useViewportKind()

/** The anchor group a thread's window stands beside, if it has one on this page. */
function windowGroup(thread: MockThread) {
  const first = threadAnchorId(store, thread)
  return (
    groups.value.find((g) => g.nodeId === first) ??
    groups.value.find((g) => g.threads.includes(thread))
  )
}

/** What a window stands beside on the canvas: its layer's top-right, its comment's pin, or 0,0. */
function windowBase(thread: MockThread): Vector {
  const group = windowGroup(thread)
  return group
    ? { x: group.bounds.x + group.bounds.width, y: group.bounds.y }
    : (originPin(thread) ?? { x: 0, y: 0 })
}

/** Where a window's top-left stands on the canvas, or null while it has no place yet. */
function windowPlace(thread: MockThread): Vector | null {
  const offset = mockUI.offsets.get(thread.id)
  if (!offset && !windowGroup(thread) && !originPin(thread)) return null
  const base = windowBase(thread)
  const { dx, dy } = offset ?? { dx: 24, dy: 0 }
  return { x: base.x + dx, y: base.y + dy }
}

/** A thread's window width, and the gap and step between a parent's window and its children's. */
const WINDOW_WIDTH = 384
const CHILD_GAP = 24
const CHILD_STEP = 48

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

// A window with neither a layer nor a pin to stand beside takes a place on the canvas the first
// time it opens, beside its parent's or in the middle of the view, and keeps it, as anchored
// windows do (the room shares it, `places.ts`), rather than the middle of whatever the view shows
// later, which would slide it across the canvas on every zoom and pan.
watch(
  () => [...mockUI.openWindows],
  (ids) => {
    for (const id of ids) {
      const thread = threadById(id)
      if (!thread || mockUI.offsets.has(id) || windowGroup(thread) || originPin(thread)) continue
      const at = besideParent(thread) ?? viewCenter()
      mockUI.offsets.set(id, { dx: at.x, dy: at.y })
    }
  },
  { immediate: true }
)

/** Whether a thread's window stands on the page shown: its own page, or any for one without. */
function onShownPage(thread: MockThread): boolean {
  return !thread.pageId || thread.pageId === store.state.currentPageId
}

interface FloatingWindow {
  id: string
  /** The thread as the window was placed; `threadOf` has it as it is now. */
  placed: MockThread
  left: number
  top: number
  place: Vector
  nodeId: string | null
  fromX: number
  fromY: number
}

function floatingWindow(thread: MockThread): FloatingWindow {
  const offset = mockUI.offsets.get(thread.id) ?? { dx: 24, dy: 0 }
  // Without a layer or a pin, the offset is the window's own place on the canvas.
  const base = windowBase(thread)
  const place = { x: base.x + offset.dx, y: base.y + offset.dy }
  const at = toLayer(place.x, place.y)
  // Where it opens from, relative to its own corner: the badge, or the comment pin.
  const from = toLayer(base.x, base.y)
  const [fromX, fromY] = [from.left - at.left, from.top - at.top]
  const nodeId = windowGroup(thread)?.nodeId ?? null
  return { id: thread.id, placed: thread, ...at, place, nodeId, fromX, fromY }
}

/**
 * Where the open windows stand, without what they show: the same list while none of them moves.
 * The group that draws them measures every window whenever the list changes, and threads change
 * with each piece of a reply: holding the threads here froze the page while a long one streamed.
 */
const windows = computed<FloatingWindow[]>((previous) => {
  const next = [...mockUI.openWindows]
    .map((id) => threadById(id))
    .filter((thread): thread is MockThread => !!thread && onShownPage(thread))
    .map(floatingWindow)
  const where = (list: FloatingWindow[]) => list.map((w) => omit(w, ['placed']))
  return previous && isEqual(where(previous), where(next)) ? previous : next
})
const threadOf = (w: FloatingWindow) => threadById(w.id) ?? w.placed

// A tab dragged out of the dock opens floating where it was dropped.
watch(
  () => mockUI.floatAt,
  (at) => {
    if (!at || !canvasEl) return
    mockUI.floatAt = null
    const thread = threadById(at.threadId)
    if (!thread) return
    const rect = canvasEl.getBoundingClientRect()
    const world = store.screenToCanvas(at.clientX - rect.left, at.clientY - rect.top)
    const nodeId = threadAnchorId(store, thread)
    const base = nodeId
      ? (() => {
          const b = store.graph.getAbsoluteBounds(nodeId)
          return { x: b.x + b.width, y: b.y }
        })()
      : // The place the window takes is from what it stands beside, as `windows` reads it.
        (originPin(thread) ?? { x: 0, y: 0 })
    mockUI.offsets.set(thread.id, { dx: world.x - base.x, dy: world.y - base.y })
    openThread(thread.id)
  }
)

/** Room kept around a window the view moves to, in screen pixels. */
const REVEAL_MARGIN = 40

/** The floating windows drawn now, by thread, for the view to find one. */
const windowElements = new Map<string, Element>()
function keepWindowElement(id: string, target: Element | ComponentPublicInstance | null) {
  const element = target && '$el' in target ? target.$el : target
  if (element instanceof Element) windowElements.set(id, element)
  else windowElements.delete(id)
}

// A window picked from a list may stand where the view is not: the view glides to it, at the
// same zoom when it fits, so picking a thread always shows it; below the fold zoom it would be a
// tag, so the view comes close enough to read it, as a pressed tag does (fork).
watch(
  () => mockUI.reveal,
  async (id) => {
    if (!id) return
    mockUI.reveal = null
    await nextTick()
    const picked = folded.value ? windows.value.find((w) => w.id === id) : undefined
    if (picked) return unfold(id, picked.place)
    const element = windowElements.get(id)
    if (!element || !canvasEl) return
    const area = canvasEl.getBoundingClientRect()
    const r = element.getBoundingClientRect()
    const inView =
      r.left >= area.left && r.right <= area.right && r.top >= area.top && r.bottom <= area.bottom
    if (inView) return
    const from = store.screenToCanvas(
      r.left - area.left - REVEAL_MARGIN,
      r.top - area.top - REVEAL_MARGIN
    )
    const to = store.screenToCanvas(
      r.right - area.left + REVEAL_MARGIN,
      r.bottom - area.top + REVEAL_MARGIN
    )
    void flyToBounds(store, from.x, from.y, to.x, to.y, { maxZoom: store.state.zoom })
  }
)

/** Room kept between a window that grew and the canvas toolbar, or the canvas's edges. */
const LIFT_GAP = 8

// A window that grew inside (05 §9.3, the takeover's confirmation) moves up just enough that the
// canvas toolbar does not cover it, and no higher than the canvas's top; one placed low by hand
// stays where it is otherwise.
watch(
  () => mockUI.lift,
  async (id) => {
    if (!id) return
    mockUI.lift = null
    await nextTick()
    const element = windowElements.get(id)
    if (!element || !canvasEl) return
    const area = canvasEl.getBoundingClientRect()
    const r = element.getBoundingClientRect()
    const bar = canvasToolbarRect()
    const besideBar = bar && r.right > bar.left && r.left < bar.right
    const floor = (besideBar ? Math.min(bar.top, area.bottom) : area.bottom) - LIFT_GAP
    const lift = Math.min(r.bottom - floor, r.top - (area.top + LIFT_GAP))
    if (lift <= 0) return
    const from = mockUI.offsets.get(id) ?? { dx: 24, dy: 0 }
    mockUI.offsets.set(id, { dx: from.dx, dy: from.dy - lift / placement.value.zoom })
  }
)

/** Where a thread's origin comment is pinned, for threads anchored to no layer. */
function originPin(thread: { originComment?: { id?: string } }) {
  const id = thread.originComment?.id
  const comment = id ? comments.threads.value.find((c) => c.id === id) : undefined
  if (!comment) return null
  const at = comments.pinPosition(comment)
  return { x: at.x + 24, y: at.y - 40 }
}

function toggleList(nodeId: string) {
  mockUI.listFor = mockUI.listFor === nodeId ? null : nodeId
  if (mockUI.listFor) bringToFront('list')
}

/**
 * Pressing in a window brings it to the front and nothing more: the selection stays, since it is
 * what the next message takes along, and changing it redraws the panels while the press lands.
 */
function focusWindow(threadId: string, _nodeId: string | null) {
  if (mockUI.focused !== threadId) mockUI.focused = threadId
  bringToFront(threadId)
}

function forwardWheel(event: WheelEvent) {
  if (!canvasEl) return
  event.preventDefault()
  canvasEl.dispatchEvent(new WheelEvent('wheel', event))
}

/**
 * A window scrolls its own messages with the wheel, but a pinch (Ctrl or Cmd with the wheel)
 * zooms the canvas under it, as it does anywhere else on the canvas.
 */
function keepWheel(event: WheelEvent) {
  event.stopPropagation()
  if (event.ctrlKey || event.metaKey) forwardWheel(event)
}

/** How far a press on a folded tag moves before it drags the tag rather than opens it. */
const TAG_DRAG_PX = 4

/**
 * Dragging a window moves it in canvas units, so it keeps its place relative to the layer. A
 * folded tag drags the same way (fork); `onTap` runs instead when the press barely moved.
 */
function startDrag(event: PointerEvent, threadId: string, onTap?: () => void) {
  if (event.button !== 0) return
  const start = { x: event.clientX, y: event.clientY }
  const from = mockUI.offsets.get(threadId) ?? { dx: 24, dy: 0 }
  const target = event.currentTarget as HTMLElement
  target.setPointerCapture(event.pointerId)
  let moved = !onTap
  const move = (e: PointerEvent) => {
    if (!moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < TAG_DRAG_PX) return
    moved = true
    const zoom = placement.value.zoom
    mockUI.offsets.set(threadId, {
      dx: from.dx + (e.clientX - start.x) / zoom,
      dy: from.dy + (e.clientY - start.y) / zoom
    })
    mockUI.windowDrag = { threadId, clientX: e.clientX, clientY: e.clientY }
  }
  const up = () => {
    target.removeEventListener('pointermove', move)
    target.removeEventListener('pointerup', up)
    if (!moved) {
      onTap?.()
      return
    }
    const zone = mockUI.dockDropZone
    mockUI.windowDrag = null
    mockUI.dockDropZone = null
    if (zone) {
      // Dropped on the right panel: dock, and forget the drag offset so undocking returns home.
      mockUI.offsets.set(threadId, from)
      dockThreadAt(threadId, zone)
    }
  }
  target.addEventListener('pointermove', move)
  target.addEventListener('pointerup', up)
}
</script>

<template>
  <div
    class="pointer-events-none absolute inset-0 z-0"
    data-canvas-overlay="threads"
    @contextmenu.stop
    @wheel="forwardWheel"
  >
    <div
      class="absolute top-0 inset-s-0"
      :style="{ transform: `translate(${placement.panX}px, ${placement.panY}px)` }"
    >
      <!-- Animations drawn over their frames, under everything else -->
      <AnimBoardLayer :zoom="placement.zoom" />

      <!-- Working-layer outlines -->
      <div
        v-for="w in working"
        :key="w.id"
        class="pointer-events-none absolute rounded-sm border-2 border-dashed"
        :class="w.color ? '' : 'border-accent/70'"
        :style="{
          left: `${w.left}px`,
          top: `${w.top}px`,
          width: `${w.width}px`,
          height: `${w.height}px`,
          borderColor: w.color ?? undefined
        }"
      >
        <span
          v-if="w.label"
          class="absolute -top-0.5 -inset-s-0.5 -translate-y-full rounded-t-sm rounded-ee-sm px-1 py-px text-[0.6rem] font-medium whitespace-nowrap text-white"
          :style="{ background: w.color ?? undefined }"
          >{{ w.label }}</span
        >
      </div>

      <!-- Star badges -->
      <template v-for="badge in badges" :key="badge.nodeId">
        <Tip :label="badgeTitle(badge.threads.length, badge.urgent)"
          ><button
            type="button"
            class="pointer-events-auto absolute flex h-6 min-w-6 items-center gap-1 rounded-full border border-border bg-panel px-1.5 text-xs shadow-md hover:shadow-lg data-[active]:ring-2 data-[active]:ring-accent"
            :style="{
              left: `${badge.left}px`,
              top: `${badge.top}px`,
              transform: `translate(-50%, -50%) ${overlayScale(placement.zoom) ?? ''}`
            }"
            :data-active="badge.selected || mockUI.listFor === badge.nodeId || undefined"
            @pointerenter="badgeHover = badge.nodeId"
            @pointerleave="badgeHover = null"
            :aria-label="badgeTitle(badge.threads.length, badge.urgent)"
            @click.stop="toggleList(badge.nodeId)"
          >
            <StateMark :state="badge.urgent" class="-ms-0.5" />
            <span class="text-surface tabular-nums">{{ badge.threads.length }}</span>
          </button></Tip
        >

        <!-- Collapsed thread list, springing open from its badge -->
        <Transition :css="false" @enter="onWindowEnter" @leave="onWindowLeave">
          <div
            v-if="mockUI.listFor === badge.nodeId"
            class="pointer-events-auto absolute"
            @wheel="keepWheel"
            :style="{
              left: `${badge.left + 16}px`,
              top: `${badge.top - 8}px`,
              transform: overlayScale(placement.zoom),
              transformOrigin: 'top left',
              zIndex: zIndexOf('list')
            }"
            data-canvas-obstacle
            @pointerdown="bringToFront('list')"
          >
            <BadgeThreadList :node-id="badge.nodeId" :threads="badge.threads" />
          </div>
        </Transition>
      </template>

      <!-- Floating windows -->
      <!-- On a phone an open thread fills the screen instead (ThreadMobileSheet) -->
      <TransitionGroup v-if="!isMobile" :css="false" @enter="onWindowEnter" @leave="onWindowLeave">
        <div
          v-for="w in windows"
          :key="w.id"
          class="pointer-events-none absolute"
          :data-from-x="w.fromX"
          :data-from-y="w.fromY"
          :style="{ left: `${w.left}px`, top: `${w.top}px`, zIndex: zIndexOf(w.id) }"
        >
          <!-- Window and tag swap in place, so the one going away never lags behind the canvas -->
          <Transition :css="false" @enter="onFoldEnter" @leave="onFoldLeave">
            <Tip v-if="folded" :label="`${threadOf(w).title} を開く`"
              ><button
                type="button"
                data-fold-tag
                class="pointer-events-auto absolute top-0 inset-s-0 flex w-max max-w-56 origin-top-left touch-none items-center gap-1.5 rounded-full border border-border bg-panel py-0.5 ps-0.5 pe-2 text-2xs text-surface shadow-lg select-none hover:bg-hover"
                data-canvas-obstacle
                @pointerdown.stop="
                  (e: PointerEvent) => startDrag(e, w.id, () => unfold(w.id, w.place))
                "
                @click="(e: MouseEvent) => e.detail === 0 && unfold(w.id, w.place)"
              >
                <Avatar
                  :name="threadOf(w).agent.name"
                  :color="threadOf(w).agent.color"
                  ai
                  size="sm"
                />
                <span class="truncate">{{ threadOf(w).title }}</span>
                <StateMark :state="threadOf(w).state" /></button
            ></Tip>
            <ThreadWindow
              v-else
              :ref="(target) => keepWindowElement(w.id, target)"
              :data-thread-window="w.id"
              :thread="threadOf(w)"
              :focused="mockUI.focused === w.id"
              class="pointer-events-auto absolute top-0 inset-s-0 origin-top-left"
              @wheel="keepWheel"
              :style="{ transform: overlayScale(placement.zoom) }"
              data-canvas-obstacle
              @focus-window="focusWindow(w.id, w.nodeId)"
              @drag-start="(e: PointerEvent) => startDrag(e, w.id)"
            />
          </Transition>
        </div>
      </TransitionGroup>
    </div>

    <!-- Shown only while some animation plays -->
    <AnimRunningBar />
    <AnimConsoleWindow />
  </div>
</template>
