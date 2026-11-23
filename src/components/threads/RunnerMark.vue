<script setup lang="ts">
import { computed } from 'vue'

import Tip from '@/components/ui/overlay/Tip.vue'

import Avatar from './Avatar.vue'

// The root is the tooltip's wrapper, which takes no box: attributes go to the element inside.
defineOptions({ inheritAttrs: false })

/**
 * Whose machine runs a thread, when it is not yours: that person's avatar, ringed by a turning
 * arc while it runs. A machine gone quiet (05 §9.3) shows faded, with no arc. The words are on
 * hover only.
 */
const {
  user,
  running,
  inverted = false,
  quiet
} = defineProps<{
  user: string
  running: boolean
  inverted?: boolean
  quiet?: 'unresponsive' | 'silent'
}>()

const label = computed(() => {
  if (quiet) return `${user} のマシンが応答しません`
  return running ? `${user} のマシンで実行中` : `${user} のマシンで待機中`
})
</script>

<template>
  <Tip :label="label"
    ><span
      v-bind="$attrs"
      class="relative inline-flex size-5 shrink-0 items-center justify-center"
      :class="quiet ? 'opacity-40 grayscale' : ''"
      :data-quiet="quiet"
    >
      <Avatar :name="user" size="sm" />
      <svg
        v-if="running && !quiet"
        viewBox="0 0 20 20"
        class="absolute inset-0 size-5 animate-spin"
        aria-hidden="true"
      >
        <circle
          cx="10"
          cy="10"
          r="9"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-dasharray="14 43"
          :class="inverted ? 'text-panel/60' : 'text-surface/70'"
        />
      </svg> </span
  ></Tip>
</template>
