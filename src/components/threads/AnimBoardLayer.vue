<script setup lang="ts">
import { computed, watch } from 'vue'

import { propertiesTab } from '@/app/ai/chat/panel'
import { useCodeLayerBoard } from '@/app/code-layers/board'
import { useEditorStore } from '@/app/editor/active-store'
import { toast } from '@/app/shell/ui'
import { MULTI_TAB, PLAY_LIMIT, anim, animsIn, toggle, undoGuard } from '@/app/threads/mock/anim'
import { bringToFront, dockAdd, dockRemove } from '@/app/threads/mock/store'
import CodeLayerPlayer from '@/components/code-layers/CodeLayerPlayer.vue'
import Tip from '@/components/ui/overlay/Tip.vue'

import AnimCell from './AnimCell.vue'

/**
 * The animations on the canvas: each drawn over its frame and scaled with the zoom, a play/stop
 * button at the top-right of each selected (or playing) one, and the memory guard's notice.
 */
const { zoom } = defineProps<{ zoom: number }>()
const store = useEditorStore()
// The document's own code layers join the board (fork, docs/05 §10).
useCodeLayerBoard(store)

const cells = computed(() => {
  void store.state.sceneVersion
  return [...anim.layers.values()]
    .filter((layer) => store.graph.getNode(layer.nodeId))
    .map((layer) => {
      const b = store.graph.getAbsoluteBounds(layer.nodeId)
      return {
        layer,
        left: b.x * zoom,
        top: b.y * zoom,
        width: b.width * zoom,
        height: b.height * zoom,
        /** The layer's own size, which a code layer's frame runs at. */
        size: { width: b.width, height: b.height },
        selected: store.state.selectedIds.has(layer.nodeId),
        hovered: store.state.hoveredNodeId === layer.nodeId
      }
    })
})

/** The selected animations, so one button can play or stop them all. */
const selected = computed(() => animsIn(store.state.selectedIds))

function toggleFor(nodeId: string) {
  // With several selected, the button on any of them acts on all of them.
  const ids = selected.value.some((l) => l.nodeId === nodeId)
    ? selected.value.map((l) => l.nodeId)
    : [nodeId]
  toggle(ids)
}

// Selecting animations opens their console: one tab per animation, added as each is selected
// (or brought forward when it is already open, docked or floating), and one tab for a multiple
// selection. Single tabs stay until closed; the multiple selection's goes with the selection.
watch(
  () => selected.value.map((l) => l.nodeId).join(','),
  () => {
    const ids = selected.value.map((l) => l.nodeId)
    // The multiple selection's tab lives only as long as that selection: it goes once fewer than
    // two animations are selected, docked or floating.
    if (ids.length < 2) {
      dockRemove(anim.dock, MULTI_TAB)
      anim.floats.delete(MULTI_TAB)
    }
    if (ids.length === 0) return
    const tab = ids.length === 1 ? ids[0] : MULTI_TAB
    if (tab === MULTI_TAB) anim.multiIds = ids
    if (anim.floats.has(tab)) {
      bringToFront(tab)
      return
    }
    const pane = anim.dock.panes.find((p) => p.tabs.includes(tab))
    if (pane) pane.active = tab
    else {
      const active = anim.dock.panes.findIndex((p) => p.active !== null)
      dockAdd(anim.dock, tab, Math.max(0, active))
    }
    propertiesTab.value = 'anim'
  }
)

// The memory guard's notice, as the app tells of anything it did on its own.
watch(
  () => anim.guard,
  (guard) => {
    if (!guard) return
    toast.warning(
      guard.free
        ? `空きメモリが少ないため、古い順に ${guard.stopped.length} 個のアニメーションを止めました(空き ${guard.free})`
        : `同時に再生できるのは ${PLAY_LIMIT} 個までのため、古い順に ${guard.stopped.length} 個を止めました`,
      {
        label: '再開',
        run: (id) => {
          undoGuard()
          toast.remove(id)
        }
      }
    )
  }
)
</script>

<template>
  <div
    v-for="cell in cells"
    :key="cell.layer.nodeId"
    class="pointer-events-none absolute overflow-hidden rounded-[inherit]"
    :style="{
      left: `${cell.left}px`,
      top: `${cell.top}px`,
      width: `${cell.width}px`,
      height: `${cell.height}px`
    }"
  >
    <CodeLayerPlayer
      v-if="cell.layer.source === 'code'"
      :layer="cell.layer"
      :width="cell.size.width"
      :height="cell.size.height"
      :zoom="zoom"
      :hovered="cell.hovered"
    />
    <div v-else class="origin-top-left" :style="{ transform: `scale(${cell.width / 220})` }">
      <AnimCell :key="cell.layer.run" :layer="cell.layer" :hovered="cell.hovered" />
    </div>
  </div>

  <!-- Play/stop at the top-right of each selected animation -->
  <template v-for="cell in cells" :key="`btn-${cell.layer.nodeId}`">
    <Tip
      v-if="cell.selected || cell.layer.playing"
      :label="
        cell.layer.playing
          ? '停止'
          : selected.length > 1 && cell.selected
            ? `選択中の ${selected.length} 個を再生`
            : '再生'
      "
      ><button
        :aria-label="
          cell.layer.playing
            ? '停止'
            : selected.length > 1 && cell.selected
              ? `選択中の ${selected.length} 個を再生`
              : '再生'
        "
        type="button"
        class="pointer-events-auto absolute flex size-6 items-center justify-center rounded-full border border-border bg-panel text-surface shadow-md hover:bg-hover data-[on]:border-accent data-[on]:text-primary"
        :data-on="cell.layer.playing || undefined"
        :style="{ left: `${cell.left + cell.width - 34}px`, top: `${cell.top + 12}px` }"
        data-canvas-obstacle
        @pointerdown.stop
        @click.stop="toggleFor(cell.layer.nodeId)"
      >
        <icon-lucide-square
          v-if="cell.layer.playing"
          class="size-2.5 fill-current"
          aria-hidden="true"
        />
        <icon-lucide-play v-else class="ms-px size-3 fill-current" aria-hidden="true" /></button
    ></Tip>
  </template>
</template>
