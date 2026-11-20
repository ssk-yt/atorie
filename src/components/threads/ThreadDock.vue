<script setup lang="ts">
import { useEventListener } from '@vueuse/core'
import { SplitterGroup, SplitterPanel, SplitterResizeHandle } from 'reka-ui'
import { tv } from 'tailwind-variants'
import { computed, ref, useTemplateRef } from 'vue'

import { useEditorStore } from '@/app/editor/active-store'
import { MULTI_TAB, anim, tabLabel } from '@/app/threads/mock/anim'
import {
  dockAddAt,
  dockIds,
  dockRemove,
  mockUI,
  threadAnchorId,
  threadById,
  type DockDropZone,
  type DockPane
} from '@/app/threads/mock/store'
import Tip from '@/components/ui/overlay/Tip.vue'
import splitterTheme from '@/theme/splitter'

import AnimConsole from './AnimConsole.vue'
import Avatar from './Avatar.vue'
import StateMark from './StateMark.vue'
import ThreadWindow from './ThreadWindow.vue'

/**
 * A dock of tabbed panes: the chats' (each tab a thread) or the animations' (each tab one
 * animation's console, plus one for a multiple selection). Tabs reorder by dragging, split the
 * dock upper and lower, and float when dragged out of the panel.
 */
const { kind } = defineProps<{ kind: 'chat' | 'anim' }>()
const dock = computed(() => (kind === 'chat' ? mockUI.dock : anim.dock))

const store = useEditorStore()
const splitterStyles = tv(splitterTheme)({ direction: 'vertical' })
const root = useTemplateRef<HTMLElement>('root')

const panes = computed(() => dock.value.panes)

/** A tab being dragged: where it came from and where the pointer is. */
const drag = ref<{
  threadId: string
  fromPane: number
  x: number
  y: number
  moved: boolean
} | null>(null)

function rootRect() {
  return root.value?.getBoundingClientRect() ?? null
}

/** Whether the pointer is over the dock at all. */
const overDock = computed(() => {
  const d = drag.value
  const rect = rootRect()
  if (!d?.moved || !rect) return false
  return d.x >= rect.left && d.x <= rect.right && d.y >= rect.top && d.y <= rect.bottom
})

/**
 * Where a dragged tab would split: a tab from the upper pane only splits downward, one from the
 * lower pane only upward, and never when it is the only tab left in the dock.
 */
const zone = computed<DockDropZone | null>(() => {
  const d = drag.value
  const rect = rootRect()
  if (!d?.moved || !rect || !overDock.value) return null
  const others = dockIds(dock.value).filter((id) => id !== d.threadId)
  if (others.length === 0) return null
  if (overStrip.value) return null
  const y = (d.y - rect.top) / rect.height
  if (d.fromPane === 0 && y > 0.6) return 'bottom'
  if (d.fromPane === 1 && y < 0.4) return 'top'
  return null
})

/** The tab strips, by pane index, so a drag can reorder tabs under the pointer. */
const strips = ref<HTMLElement[]>([])
function setStrip(el: unknown, index: number) {
  if (el instanceof HTMLElement) strips.value[index] = el
}

/** The pane whose tab strip the pointer is over, if any. */
const overStrip = computed<number | null>(() => {
  const d = drag.value
  if (!d?.moved) return null
  for (const [i, el] of strips.value.entries()) {
    const r = el?.getBoundingClientRect()
    if (r && d.x >= r.left && d.x <= r.right && d.y >= r.top - 4 && d.y <= r.bottom + 4) return i
  }
  return null
})

/** Reorder live: place the dragged tab in the strip under the pointer, at the pointer's slot. */
function reorderUnderPointer() {
  const d = drag.value
  const i = overStrip.value
  if (!d || i === null) return
  const strip = strips.value[i]
  const pane = dock.value.panes[i]
  if (!strip || !pane) return
  const siblings = [...strip.children].filter(
    (el): el is HTMLElement =>
      el instanceof HTMLElement && el.dataset.tabId !== undefined && el.dataset.tabId !== d.threadId
  )
  let index = siblings.findIndex((el) => {
    const r = el.getBoundingClientRect()
    return d.x < r.left + r.width / 2
  })
  if (index === -1) index = siblings.length
  const rest = pane.tabs.filter((id) => id !== d.threadId)
  if (!pane.tabs.includes(d.threadId)) {
    // Coming from the other pane: take it out of there.
    for (const other of dock.value.panes) {
      other.tabs = other.tabs.filter((id) => id !== d.threadId)
      if (other.active === d.threadId) other.active = other.tabs[0] ?? null
    }
  }
  rest.splice(index, 0, d.threadId)
  if (rest.join(',') !== pane.tabs.join(',')) pane.tabs = rest
  pane.active = d.threadId
}

/** Shows a tab and selects what it is about: the thread's layer, or the animation(s). */
function activate(paneIndex: number, id: string) {
  const pane = dock.value.panes[paneIndex]
  pane.active = id
  if (kind === 'anim') {
    store.select(id === MULTI_TAB ? anim.multiIds : [id])
    return
  }
  mockUI.focused = id
  const thread = threadById(id)
  const nodeId = thread ? threadAnchorId(store, thread) : null
  if (nodeId) store.select([nodeId])
}

function close(id: string) {
  dockRemove(dock.value, id)
}

function label(id: string) {
  return kind === 'anim' ? tabLabel(id) : (threadById(id)?.title ?? '')
}
function color(id: string) {
  return kind === 'anim' ? anim.layers.get(id)?.color : threadById(id)?.agent.color
}

function startTabDrag(event: PointerEvent, paneIndex: number, id: string) {
  // Listen on the window: live reordering re-creates the tab element when it changes panes,
  // which would strand listeners (and pointer capture) on the removed element.
  event.preventDefault()
  drag.value = {
    threadId: id,
    fromPane: paneIndex,
    x: event.clientX,
    y: event.clientY,
    moved: false
  }
  const move = (e: PointerEvent) => {
    if (!drag.value) return
    if (Math.hypot(e.clientX - drag.value.x, e.clientY - drag.value.y) > 4) drag.value.moved = true
    drag.value.x = e.clientX
    drag.value.y = e.clientY
    if (drag.value.moved) reorderUnderPointer()
  }
  const up = (e: PointerEvent) => {
    for (const stop of listeners) stop()
    const d = drag.value
    const wasOver = overDock.value
    const dropZone = zone.value
    drag.value = null
    if (!d) return
    if (!d.moved) {
      activate(paneIndex, id)
      return
    }
    if (!wasOver) {
      // Out of the panel: the tab becomes a floating window where it was dropped.
      dockRemove(dock.value, id)
      if (kind === 'anim') anim.floats.set(id, { x: e.clientX, y: e.clientY })
      else mockUI.floatAt = { threadId: id, clientX: e.clientX, clientY: e.clientY }
      return
    }
    if (dropZone) dockAddAt(dock.value, id, dropZone)
    // Otherwise the live reordering already placed it; drop empty panes.
    dock.value.panes = dock.value.panes.filter((pane, i) => i === 0 || pane.tabs.length > 0)
  }
  const listeners = [
    useEventListener(window, 'pointermove', move),
    useEventListener(window, 'pointerup', up),
    useEventListener(window, 'pointercancel', up)
  ]
}

function paneThread(pane: DockPane) {
  return pane.active ? threadById(pane.active) : undefined
}
</script>

<template>
  <div ref="root" class="relative flex min-h-0 flex-1 flex-col">
    <SplitterGroup direction="vertical" class="flex min-h-0 flex-1 flex-col">
      <template v-for="(pane, i) in panes" :key="i">
        <SplitterResizeHandle v-if="i > 0" :class="splitterStyles.handle()">
          <div :class="splitterStyles.divider()" />
        </SplitterResizeHandle>
        <SplitterPanel :min-size="20" class="flex min-h-0 flex-col">
          <!-- Tab strip -->
          <div
            :ref="(el) => setStrip(el, i)"
            class="flex min-h-8 items-end gap-0.5 overflow-x-auto border-b border-border px-1"
          >
            <Tip v-for="id in pane.tabs" :key="id" :label="label(id)"
              ><button
                type="button"
                class="group/tab flex shrink-0 cursor-grab items-center gap-1.5 rounded-t border-b-2 border-transparent px-2 py-1.5 text-xs text-muted select-none hover:text-surface data-[on]:border-accent data-[on]:text-surface data-[dragging]:opacity-30"
                :class="
                  kind === 'chat'
                    ? pane.active === id
                      ? 'max-w-60 min-w-0 shrink'
                      : ''
                    : 'max-w-36'
                "
                :data-tab-id="id"
                :data-on="pane.active === id || undefined"
                :data-dragging="(drag?.moved && drag.threadId === id) || undefined"
                @pointerdown="startTabDrag($event, i, id)"
              >
                <icon-lucide-layers
                  v-if="id === MULTI_TAB"
                  class="size-3 shrink-0"
                  aria-hidden="true"
                />
                <Avatar
                  v-else-if="kind === 'chat' && threadById(id)"
                  :name="threadById(id)!.agent.name"
                  :color="threadById(id)!.agent.color"
                  ai
                  size="sm"
                />
                <span
                  v-else
                  class="size-2 shrink-0 rounded-full"
                  :style="{ background: color(id) }"
                />
                <!-- A chat tab shows its title only while chosen; the others are its agent and state -->
                <span v-if="kind !== 'chat' || pane.active === id" class="truncate">{{
                  label(id)
                }}</span>
                <StateMark
                  v-if="kind === 'chat' && threadById(id)"
                  :state="threadById(id)!.state"
                />
                <Tip v-else-if="kind === 'anim' && anim.layers.get(id)?.playing" label="再生中"
                  ><span class="size-1.5 shrink-0 rounded-full bg-accent"
                /></Tip>
                <Tip label="閉じる"
                  ><span
                    role="button"
                    class="rounded p-0.5 opacity-0 group-hover/tab:opacity-100 hover:bg-hover"
                    @pointerdown.stop
                    @click.stop="close(id)"
                  >
                    <icon-lucide-x class="size-3" aria-hidden="true" /> </span
                ></Tip></button
            ></Tip>
          </div>
          <AnimConsole
            v-if="kind === 'anim' && pane.active"
            :key="pane.active"
            :tab-id="pane.active"
          />
          <ThreadWindow
            v-else-if="paneThread(pane)"
            :key="pane.active ?? ''"
            :thread="paneThread(pane)!"
            :focused="mockUI.focused === pane.active"
            docked
            @focus-window="mockUI.focused = pane.active"
          />
          <div v-else class="flex-1" />
        </SplitterPanel>
      </template>
    </SplitterGroup>

    <!-- Split guide: the upper or lower part, only while another tab stays docked -->
    <div
      v-if="zone"
      class="pointer-events-none absolute inset-x-2 rounded-lg border-2 border-dashed border-accent/70 bg-accent/10"
      :class="zone === 'top' ? 'top-2 bottom-1/2' : 'top-1/2 bottom-2'"
    />

    <!-- The dragged tab follows the pointer; outside the dock it previews a floating window.
         Teleported, since the side panel's `contain: paint` would trap and clip a fixed element. -->
    <Teleport to="body">
      <template v-if="drag?.moved">
        <div
          v-if="overDock"
          class="pointer-events-none fixed z-[1000] flex -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 rounded border border-border bg-panel px-2 py-1 text-xs text-surface shadow-lg"
          :style="{ left: `${drag.x}px`, top: `${drag.y}px` }"
        >
          <span class="size-2 rounded-full" :style="{ background: color(drag.threadId) }" />
          <span class="max-w-40 truncate">{{ label(drag.threadId) }}</span>
        </div>
        <div
          v-else
          class="pointer-events-none fixed z-[1000] rounded-lg border-2 border-dashed border-accent/70 bg-accent/10"
          :class="kind === 'anim' ? 'h-80 w-72' : 'h-64 w-96'"
          :style="{ left: `${drag.x}px`, top: `${drag.y}px` }"
        />
      </template>
    </Teleport>
  </div>
</template>
