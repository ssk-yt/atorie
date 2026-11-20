<script setup lang="ts">
import { useEventListener } from '@vueuse/core'

import { propertiesTab } from '@/app/ai/chat/panel'
import { anim, tabLabel } from '@/app/threads/mock/anim'
import { bringToFront, dockAdd, dockAddAt, mockUI, zIndexOf } from '@/app/threads/mock/store'
import { onWindowEnter, onWindowLeave } from '@/app/threads/mock/window-motion'
import Tip from '@/components/ui/overlay/Tip.vue'

import AnimConsole from './AnimConsole.vue'

/**
 * Animation consoles floating over the canvas, one per tab dragged out of the animations dock:
 * drag one by its header, drop it on the right panel to dock it again (whole, upper or lower
 * part), or dock it with the button.
 */
function startDrag(event: PointerEvent, id: string) {
  const at = anim.floats.get(id)
  if (!at) return
  bringToFront(id)
  const move = (e: PointerEvent) => {
    anim.floats.set(id, {
      x: at.x + e.clientX - event.clientX,
      y: at.y + e.clientY - event.clientY
    })
    mockUI.windowDrag = { threadId: id, clientX: e.clientX, clientY: e.clientY }
  }
  const up = () => {
    for (const stop of listeners) stop()
    const zone = mockUI.dockDropZone
    mockUI.windowDrag = null
    mockUI.dockDropZone = null
    if (zone) {
      anim.floats.delete(id)
      dockAddAt(anim.dock, id, zone)
      propertiesTab.value = 'anim'
    }
  }
  const listeners = [
    useEventListener(window, 'pointermove', move),
    useEventListener(window, 'pointerup', up)
  ]
}

function dock(id: string) {
  anim.floats.delete(id)
  dockAdd(anim.dock, id)
  propertiesTab.value = 'anim'
}
</script>

<template>
  <Teleport to="body">
    <TransitionGroup :css="false" @enter="onWindowEnter" @leave="onWindowLeave">
      <section
        v-for="[id, at] in anim.floats"
        :key="id"
        class="fixed flex max-h-[70vh] w-72 flex-col overflow-hidden rounded-lg border border-border bg-panel text-xs text-surface shadow-2xl"
        :style="{ left: `${at.x}px`, top: `${at.y}px`, zIndex: 800 + zIndexOf(id) }"
        @pointerdown="bringToFront(id)"
        @wheel.stop
      >
        <header
          class="flex cursor-move items-center gap-2 border-b border-border px-3 py-2 select-none"
          @pointerdown="startDrag($event, id)"
        >
          <span
            class="size-2 shrink-0 rounded-full"
            :style="{ background: anim.layers.get(id)?.color }"
          />
          <span class="flex-1 truncate font-semibold">{{ tabLabel(id) }}</span>
          <Tip label="右パネルにドック"
            ><button
              aria-label="右パネルにドック"
              type="button"
              class="rounded p-0.5 text-muted hover:bg-hover hover:text-surface"
              @pointerdown.stop
              @click="dock(id)"
            >
              <icon-lucide-panel-right
                data-direction="physical"
                class="size-3.5"
                aria-hidden="true"
              /></button
          ></Tip>
          <Tip label="閉じる"
            ><button
              aria-label="閉じる"
              type="button"
              class="rounded p-0.5 text-muted hover:bg-hover hover:text-surface"
              @pointerdown.stop
              @click="anim.floats.delete(id)"
            >
              <icon-lucide-x class="size-3.5" aria-hidden="true" /></button
          ></Tip>
        </header>
        <AnimConsole :tab-id="id" />
      </section>
    </TransitionGroup>
  </Teleport>
</template>
