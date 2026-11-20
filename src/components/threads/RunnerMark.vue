<script setup lang="ts">
import Tip from '@/components/ui/overlay/Tip.vue'

import Avatar from './Avatar.vue'

// The root is the tooltip's wrapper, which takes no box: attributes go to the element inside.
defineOptions({ inheritAttrs: false })

/**
 * Whose machine runs a thread, when it is not yours: that person's avatar, ringed by a turning
 * arc while it runs. The words are on hover only.
 */
const {
  user,
  running,
  inverted = false
} = defineProps<{ user: string; running: boolean; inverted?: boolean }>()
</script>

<template>
  <Tip :label="running ? `${user} のマシンで実行中` : `${user} のマシンで待機中`"
    ><span v-bind="$attrs" class="relative inline-flex size-5 shrink-0 items-center justify-center">
      <Avatar :name="user" size="sm" />
      <svg
        v-if="running"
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
