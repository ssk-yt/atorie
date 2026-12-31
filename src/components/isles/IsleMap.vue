<script setup lang="ts">
import { computed } from 'vue'

import { computeBounds } from '@open-pencil/scene-graph/geometry'

import { enterIsle, useIsles } from '@/app/editor/isles/use'
import type { EditorStore } from '@/app/editor/session'
import IconButton from '@/components/ui/button/IconButton.vue'

import { linkLine } from './curve'

/** The small map above the layers: every isle in its place, the open one marked. */
const { store } = defineProps<{ store: EditorStore }>()
const { isles, links, current } = useIsles(store)

const WIDTH = 224
const HEIGHT = 128
const MARGIN = 10
const boxes = computed(() => {
  const { x, y, width: w, height: h } = computeBounds(isles.value.map((isle) => isle.bounds))
  const scale = Math.min((WIDTH - MARGIN * 2) / w, (HEIGHT - MARGIN * 2) / h)
  const [left, top] = [(WIDTH - w * scale) / 2, (HEIGHT - h * scale) / 2]
  return isles.value.map((isle) => ({
    ...isle,
    x: left + (isle.bounds.x - x) * scale,
    y: top + (isle.bounds.y - y) * scale,
    width: isle.bounds.width * scale,
    height: isle.bounds.height * scale,
    on: isle.id === current.value?.id
  }))
})
const lines = computed(() => {
  const byId = new Map(boxes.value.map((box) => [box.id, box]))
  return links.value.flatMap(({ from, to }) => {
    const [a, b] = [byId.get(from), byId.get(to)]
    if (!a || !b) return []
    const box = ({ x, y, width, height }: typeof a) => ({ left: x, top: y, width, height })
    return [{ id: `${from}-${to}`, path: linkLine(box(a), box(b)).path }]
  })
})
</script>

<template>
  <section v-if="store.state.isles" class="shrink-0 border-b border-border" data-test-id="isle-map">
    <header class="flex h-8 items-center justify-between ps-3 pe-1.5">
      <span class="text-2xs font-semibold text-surface">エリア</span>
      <IconButton v-if="current" label="地図に戻る (Esc)" @click="enterIsle(store, null)">
        <icon-lucide-map class="size-3.5" />
      </IconButton>
    </header>
    <svg :viewBox="`0 0 ${WIDTH} ${HEIGHT}`" class="block w-full pb-1">
      <path
        v-for="line in lines"
        :key="line.id"
        :d="line.path"
        fill="none"
        class="stroke-muted/60"
      />
      <g
        v-for="box in boxes"
        :key="box.id"
        role="button"
        :aria-label="box.name"
        class="cursor-pointer"
        @click="enterIsle(store, box.id)"
      >
        <title>{{ box.name }}</title>
        <rect
          :x="box.x"
          :y="box.y"
          :width="box.width"
          :height="box.height"
          rx="3"
          class="stroke-none"
          :class="box.on ? 'fill-accent' : 'fill-muted/25 hover:fill-muted/45'"
        />
        <text
          :x="box.x + box.width / 2"
          :y="box.y + box.height / 2"
          text-anchor="middle"
          dominant-baseline="central"
          class="pointer-events-none text-3xs font-semibold"
          :class="box.on ? 'fill-white' : 'fill-surface'"
        >
          {{ box.key }}
        </text>
      </g>
    </svg>
  </section>
</template>
