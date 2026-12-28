<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue'

import type { ViewportTransform } from '@open-pencil/core/geometry'
import { useViewportKind } from '@open-pencil/vue/editor/viewport-kind'

import { useComments } from '@/app/comments/use'
import { useEditorStore } from '@/app/editor/active-store'
import { holds } from '@/app/editor/isles/shown'
import { enterIsle, runIsles, useIsles, type IsleSide } from '@/app/editor/isles/use'
import Tip from '@/components/ui/overlay/Tip.vue'

import { linkLine } from './curve'
import IsleKey from './IsleKey.vue'

/**
 * Isles over the canvas (beta, docs/08): on the map, their names, keys, and the lines between
 * them; inside one, the way back and its neighbours along the canvas's edges.
 */
const { active, drawn = null } = defineProps<{
  active: boolean
  drawn?: ViewportTransform | null
}>()

const store = useEditorStore()
const { isMobile } = useViewportKind()
runIsles(store, () => active)
const { isles, links, current, neighbours } = useIsles(store)
const comments = useComments()
const view = computed<ViewportTransform>(() => drawn ?? store.state)

const placed = computed(() =>
  isles.value.map((isle) => {
    const { x, y, width, height } = isle.bounds
    const { zoom, panX, panY } = view.value
    const pins = comments.threads.value.filter(
      (thread) =>
        !thread.deleted &&
        !thread.resolved &&
        thread.pageId === store.state.currentPageId &&
        holds(isle.bounds, comments.pinPosition(thread))
    ).length
    return {
      ...isle,
      pins,
      left: x * zoom + panX,
      top: y * zoom + panY,
      width: width * zoom,
      height: height * zoom
    }
  })
)
/** Room above an isle for its name, which a line stops short of. */
const NAME_HEIGHT = 30
const lines = computed(() => {
  const byId = new Map(placed.value.map((isle) => [isle.id, isle]))
  return links.value.flatMap(({ from, to, label }) => {
    const [a, b] = [byId.get(from), byId.get(to)]
    return a && b ? [{ id: `${from}-${to}`, label, ...linkLine(a, b, NAME_HEIGHT) }] : []
  })
})

const BACK_LABEL = '地図に戻る (Esc)'
const SIDES: { side: IsleSide; place: string }[] = [
  { side: 'top', place: 'top-7 inset-x-0 mx-auto w-fit' },
  { side: 'left', place: 'inset-s-7 top-1/2 -translate-y-1/2 flex-col' },
  { side: 'right', place: 'inset-e-3 top-1/2 -translate-y-1/2 flex-col items-end' },
  { side: 'bottom', place: 'bottom-18 inset-x-0 mx-auto w-fit' }
]
const strips = computed(() =>
  SIDES.map(({ side, place }) => ({
    side,
    place,
    signs: neighbours.value.filter((neighbour) => neighbour.side === side)
  })).filter(({ signs }) => signs.length > 0)
)

// The name of the isle just opened shows large for a moment, so a jump by key says where it went.
const ANNOUNCED_MS = 900
const announced = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
watch(
  () => store.state.isleId,
  (id) => {
    clearTimeout(timer)
    announced.value = !!id
    if (id) timer = setTimeout(() => (announced.value = false), ANNOUNCED_MS)
  }
)
onScopeDispose(() => clearTimeout(timer))
</script>

<template>
  <div
    v-if="store.state.isles && active"
    class="pointer-events-none absolute inset-0 overflow-hidden text-xs select-none"
    :class="current && 'z-1'"
    data-test-id="isle-layer"
  >
    <template v-if="!current">
      <svg class="absolute inset-0 size-full text-muted" aria-hidden="true">
        <g
          v-for="line in lines"
          :key="line.id"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
        >
          <path :d="line.path" />
        </g>
      </svg>
      <template v-if="!isMobile">
        <span
          v-for="line in lines.filter((l) => l.label)"
          :key="line.id"
          class="absolute -translate-x-1/2 -translate-y-[calc(100%+0.25rem)] rounded bg-canvas px-1.5 py-px whitespace-nowrap text-muted"
          :style="{ left: `${line.middle.x}px`, top: `${line.middle.y}px` }"
        >
          {{ line.label }}
        </span>
      </template>
      <button
        v-for="isle in placed"
        :key="isle.id"
        type="button"
        data-test-id="isle-name"
        class="pointer-events-auto absolute flex -translate-y-full items-center gap-1.5 pb-1.5 font-semibold text-surface"
        :style="{
          left: `${isle.left}px`,
          top: `${isle.top}px`,
          maxWidth: `${Math.max(isle.width, 64)}px`
        }"
        @click="enterIsle(store, isle.id)"
      >
        <IsleKey v-if="isle.key" :digit="isle.key" />
        <span class="truncate">{{ isle.name }}</span>
        <span v-if="isle.pins" class="flex items-center gap-0.5 font-normal text-muted">
          <icon-lucide-message-circle class="size-3" />{{ isle.pins }}
        </span>
      </button>
    </template>

    <template v-else>
      <div
        class="absolute flex items-center rounded-lg border border-border bg-panel p-0.5 shadow-md"
        :class="isMobile ? 'inset-x-0 top-14 mx-auto w-fit' : 'inset-s-7 top-7'"
        data-test-id="isle-crumb"
      >
        <Tip :label="BACK_LABEL" side="bottom">
          <button
            type="button"
            aria-label="地図に戻る"
            data-test-id="isle-back"
            class="pointer-events-auto flex h-6 items-center rounded-md px-1.5 text-muted hover:bg-hover hover:text-surface"
            @click="enterIsle(store, null)"
          >
            <icon-lucide-map class="size-3.5" />
          </button>
        </Tip>
        <span class="flex items-center gap-1.5 px-1.5 font-semibold text-surface">
          <IsleKey v-if="current.key" :digit="current.key" />{{ current.name }}
        </span>
      </div>
      <template v-if="!isMobile">
        <div
          v-for="strip in strips"
          :key="strip.side"
          class="absolute flex gap-1.5"
          :class="strip.place"
        >
          <Tip
            v-for="{ isle } in strip.signs"
            :key="isle.id"
            :label="isle.key ? `${isle.name}へ (${isle.key})` : `${isle.name}へ`"
            :side="strip.side === 'top' ? 'bottom' : 'top'"
          >
            <button
              type="button"
              :aria-label="isle.name"
              data-test-id="isle-sign"
              class="pointer-events-auto flex h-7 items-center gap-1.5 rounded-lg border border-border bg-panel px-1.5 whitespace-nowrap text-surface shadow-md hover:bg-hover"
              @click="enterIsle(store, isle.id)"
            >
              <icon-lucide-chevron-left
                v-if="strip.side === 'left'"
                data-direction="physical"
                class="size-3 text-muted"
              />
              <icon-lucide-chevron-up v-if="strip.side === 'top'" class="size-3 text-muted" />
              <icon-lucide-chevron-down v-if="strip.side === 'bottom'" class="size-3 text-muted" />
              <IsleKey v-if="isle.key" :digit="isle.key" />
              {{ isle.name }}
              <icon-lucide-chevron-right
                v-if="strip.side === 'right'"
                data-direction="physical"
                class="size-3 text-muted"
              />
            </button>
          </Tip>
        </div>
      </template>
      <Transition leave-active-class="transition-opacity duration-200" leave-to-class="opacity-0">
        <div
          v-if="announced && !isMobile"
          class="absolute inset-x-0 top-1/3 mx-auto w-fit rounded-xl bg-panel/90 px-5 py-2.5 text-lg font-semibold text-surface shadow-lg"
        >
          {{ current.name }}
        </div>
      </Transition>
    </template>
  </div>
</template>
