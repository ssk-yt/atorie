<script setup lang="ts">
import { computed } from 'vue'

import { mockUI } from '@/app/threads/mock/store'

/**
 * A monogram avatar. People are plain circles; agents carry the mark chosen in the scene bar:
 * A a rounded square, B a small sparkle badge, C a double ring, D a hexagon.
 */
const {
  name,
  color,
  ai = false,
  size = 'md'
} = defineProps<{
  name: string
  color?: string
  ai?: boolean
  size?: 'sm' | 'md' | 'lg'
}>()

const initial = computed(() => name.slice(0, 1).toUpperCase())
const SIZE_CLASS = {
  sm: 'size-4 text-[0.55rem]',
  md: 'size-5 text-[0.65rem]',
  lg: 'size-7 text-xs'
} as const
const px = computed(() => SIZE_CLASS[size])
const mark = computed(() => (ai ? mockUI.aiMark : null))
const shape = computed(() => {
  if (!ai) return 'rounded-full'
  if (mark.value === 'A') return 'rounded-[30%]'
  if (mark.value === 'D') return '[clip-path:polygon(50%_0,100%_25%,100%_75%,50%_100%,0_75%,0_25%)]'
  return 'rounded-full'
})
const style = computed(() =>
  ai ? { background: color } : { background: 'var(--color-hover)', color: 'var(--color-surface)' }
)
</script>

<template>
  <span class="relative inline-flex shrink-0" :class="px">
    <span
      class="flex size-full items-center justify-center font-semibold text-white"
      :class="[
        shape,
        ai ? '' : 'border border-border',
        ai && mark === 'C' ? 'ring-1 ring-current ring-offset-1 ring-offset-panel' : ''
      ]"
      :style="[style, ai && mark === 'C' ? { color } : {}]"
    >
      <span :style="ai && mark === 'C' ? { color: '#fff' } : {}">{{ initial }}</span>
    </span>
    <span
      v-if="ai && mark === 'B'"
      class="absolute -inset-e-1 flex items-center justify-center rounded-full bg-panel text-surface ring-1 ring-border"
      :class="['-bottom-1', size === 'lg' ? 'size-3.5' : 'size-2.5']"
    >
      <icon-lucide-sparkles :class="size === 'lg' ? 'size-2' : 'size-1.5'" aria-hidden="true" />
    </span>
  </span>
</template>
