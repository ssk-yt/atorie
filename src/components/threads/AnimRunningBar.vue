<script setup lang="ts">
import { computed, ref } from 'vue'

import { useEditorStore } from '@/app/editor/active-store'
import { playingIds, stopAll } from '@/app/threads/mock/anim'
import { flyToBounds } from '@/app/threads/mock/camera'
import Tip from '@/components/ui/overlay/Tip.vue'

/**
 * Shown only while something plays: how many, a way to find them, and one button that stops
 * them all, for when it is not clear where on the canvas the motion is.
 */
const store = useEditorStore()
const count = computed(() => playingIds.value.length)
const next = ref(0)

/** Where it sits over the canvas, from the bottom-left; moved by dragging anywhere but a button. */
const at = ref({ left: 12, bottom: 12 })
function startDrag(event: PointerEvent) {
  if ((event.target as HTMLElement).closest('button')) return
  const start = { x: event.clientX, y: event.clientY, ...at.value }
  const target = event.currentTarget as HTMLElement
  target.setPointerCapture(event.pointerId)
  const move = (e: PointerEvent) => {
    at.value = {
      left: Math.max(0, start.left + e.clientX - start.x),
      bottom: Math.max(0, start.bottom - (e.clientY - start.y))
    }
  }
  const up = () => {
    target.removeEventListener('pointermove', move)
    target.removeEventListener('pointerup', up)
  }
  target.addEventListener('pointermove', move)
  target.addEventListener('pointerup', up)
}

/** Each press shows the next playing animation, so all of them can be found in turn. */
function find() {
  const ids = playingIds.value
  if (ids.length === 0) return
  const id = ids[next.value % ids.length]
  next.value++
  const b = store.graph.getAbsoluteBounds(id)
  store.select([id])
  void flyToBounds(store, b.x - 200, b.y - 200, b.x + b.width + 200, b.y + b.height + 200, {
    maxZoom: 1
  })
}
</script>

<template>
  <div
    v-if="count > 0"
    class="pointer-events-auto absolute z-40 flex cursor-grab items-center gap-1 rounded-full border border-border bg-panel/95 py-1.5 ps-4 pe-2 text-xs text-surface shadow-lg backdrop-blur select-none active:cursor-grabbing"
    :style="{ left: `${at.left}px`, bottom: `${at.bottom}px` }"
    data-canvas-obstacle
    @pointerdown="startDrag"
  >
    <icon-lucide-clapperboard class="size-4 text-muted" aria-hidden="true" />
    <Tip :label="`${count} 個のアニメーションが再生中`"
      ><span class="ms-1.5 me-2 tabular-nums">{{ count }}</span></Tip
    >
    <Tip label="再生中のものを順に表示"
      ><button
        aria-label="再生中のものを順に表示"
        type="button"
        class="rounded-full p-2 text-muted hover:bg-hover hover:text-surface"
        @click="find"
      >
        <icon-lucide-locate-fixed class="size-4" aria-hidden="true" /></button
    ></Tip>
    <Tip label="すべて停止"
      ><button
        aria-label="すべて停止"
        type="button"
        class="rounded-full p-2 text-muted hover:bg-hover hover:text-surface"
        @click="stopAll"
      >
        <icon-lucide-square class="size-3.5 fill-current" aria-hidden="true" /></button
    ></Tip>
  </div>
</template>
